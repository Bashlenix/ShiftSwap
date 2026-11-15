import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DateTime } from 'luxon';
import { EligibilityLoader } from '../src/matching/eligibility-loader';
import { checkEligibility } from '../src/matching/eligibility';
import type { OrgContext } from '../src/tenancy/org-context.decorator';
import { createApp } from '../src/app.factory';
import { createAuth } from '../src/auth/auth';
import { PrismaService } from '../src/prisma/prisma.service';
import type { OfferDetailDto, TradeOptionDto, TradeReviewDto } from '@shiftswap/shared';
import { DEMO_OFFER_LEAD_MIN, DEMO_PASSWORD } from '../src/seed/demo-data';
import { seedDemo } from '../src/seed/seed-demo';

const COUNTS = {
  users: 6,
  organizations: 2,
  memberships: 9,
  skills: 4,
  preferences: 14,
  shifts: 12,
  offers: 2,
  acceptances: 2,
  invites: 1,
  notifications: 3,
  trades: 1,
};

describe('seedDemo', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createApp();
    await app.init();
    prisma = app.get(PrismaService);
  });
  afterAll(async () => {
    await app?.close();
  });

  it('seeds the demo data and is idempotent', async () => {
    const auth = createAuth(prisma, process.env);
    expect(await seedDemo(prisma, auth)).toEqual(COUNTS);
    expect(await seedDemo(prisma, auth)).toEqual(COUNTS);

    const lukas = await prisma.user.findUniqueOrThrow({
      where: { email: 'lukas@shiftswap.test' },
      include: { memberships: true },
    });
    expect(lukas.memberships.filter((m) => m.status === 'ACTIVE')).toHaveLength(2);

    const paul = await prisma.membership.findFirstOrThrow({
      where: { displayName: 'Paul Weber' },
    });
    expect(paul.userId).toBeNull();
    expect(paul.email).toBeNull();
    expect(paul.accessLevel).toBe('EMPLOYEE');
  });

  it('resets tables added later that reference memberships (FK RESTRICT)', async () => {
    const auth = createAuth(prisma, process.env);
    await seedDemo(prisma, auth);
    await prisma.$executeRawUnsafe(
      `CREATE TABLE test_reset_notes (
         id serial PRIMARY KEY,
         membership_id text NOT NULL REFERENCES memberships(id) ON DELETE RESTRICT
       )`,
    );
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO test_reset_notes (membership_id) SELECT id FROM memberships LIMIT 1`,
      );
      expect(await seedDemo(prisma, auth)).toEqual(COUNTS);
      const [{ count }] = await prisma.$queryRawUnsafe<{ count: bigint }[]>(
        `SELECT count(*) AS count FROM test_reset_notes`,
      );
      expect(Number(count)).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TABLE test_reset_notes`);
    }
  });

  it('lets a demo user sign in with a mixed-case email', async () => {
    await request(app.getHttpServer())
      .post('/api/auth/sign-in/email')
      .set('Origin', 'http://localhost:5173')
      .set('X-Forwarded-For', '10.9.0.1')
      .send({ email: 'Anna@ShiftSwap.test', password: DEMO_PASSWORD })
      .expect(200);
  });

  describe('demo facts', () => {
    const loader = new EligibilityLoader();

    beforeAll(async () => {
      await seedDemo(prisma, createAuth(prisma, process.env));
    });

    async function orgCtx(name: string): Promise<OrgContext> {
      const org = await prisma.organization.findFirstOrThrow({ where: { name } });
      return {
        orgId: org.id,
        membershipId: '',
        accessLevel: 'MANAGER',
        timezone: org.timezone,
        leadTimeMin: org.offerLeadTimeMin,
        policy: {
          timezone: org.timezone,
          defaultWeeklyLimitMin: org.defaultWeeklyLimitMin,
          minRestMin: org.minRestMin,
          maxDailyMin: org.maxDailyMin,
        },
      };
    }

    async function eligibility(shiftStartDayOffset: number, hhmm: string, email: string) {
      const org = await orgCtx('Café Lindenhof');
      const today = DateTime.now().setZone('Europe/Berlin').startOf('day');
      const day = today.plus({ days: shiftStartDayOffset });
      const [h, m] = hhmm.split(':').map(Number);
      const startAt = day.set({ hour: h, minute: m }).toJSDate();
      const shift = await prisma.shift.findFirstOrThrow({
        where: { organizationId: org.orgId, startAt },
        include: { skills: true },
      });
      const member = await prisma.membership.findFirstOrThrow({
        where: { organizationId: org.orgId, email },
      });
      const target = loader.toTargetShift(shift);
      const loaded = await loader.load(prisma, org, target, [member.id]);
      return checkEligibility(loaded.get(member.id)!.ctx, target);
    }

    it('Lukas is blocked from L3 by DAILY_LIMIT; Anna is eligible', async () => {
      const lukas = await eligibility(2, '07:00', 'lukas@shiftswap.test');
      expect(lukas.eligible).toBe(false);
      // MIN_REST also fails (L4 starts 4 h after L3 ends); DAILY_LIMIT is the headline reason.
      expect(lukas.failedRules).toContain('DAILY_LIMIT');
      expect((await eligibility(2, '07:00', 'anna@shiftswap.test')).eligible).toBe(true);
    });

    it('Lukas and Mia are eligible for the give-away shift L5', async () => {
      expect((await eligibility(3, '18:00', 'lukas@shiftswap.test')).eligible).toBe(true);
      expect((await eligibility(3, '18:00', 'mia@shiftswap.test')).eligible).toBe(true);
    });

    it('every seeded shift and offer expiry lies after the seeding time', async () => {
      const now = new Date();
      const shifts = await prisma.shift.findMany();
      expect(shifts).toHaveLength(12);
      for (const s of shifts) expect(s.startAt.getTime()).toBeGreaterThan(now.getTime());
      for (const o of await prisma.offer.findMany()) {
        expect(o.expiresAt.getTime()).toBeGreaterThan(now.getTime());
      }
      for (const t of await prisma.tradeRequest.findMany()) {
        expect(t.expiresAt.getTime()).toBeGreaterThan(now.getTime());
      }
    });

    it("seeds Jonas Braun's pending invite without sending mail", async () => {
      const invite = await prisma.invite.findFirstOrThrow({
        include: { membership: true, createdBy: true },
      });
      expect(invite.email).toBe('jonas@shiftswap.test');
      expect(invite.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(invite.acceptedAt).toBeNull();
      expect(invite.revokedAt).toBeNull();
      const week = 7 * 24 * 3600_000;
      expect(
        Math.abs(invite.expiresAt.getTime() - (invite.createdAt.getTime() + week)),
      ).toBeLessThan(60_000);
      expect(invite.createdBy.displayName).toBe('Maria Keller');
      expect(invite.membership.displayName).toBe('Jonas Braun');
      expect(invite.membership.accessLevel).toBe('EMPLOYEE');
      expect(invite.membership.userId).toBeNull();
      const skills = await prisma.membershipSkill.findMany({
        where: { membershipId: invite.membershipId },
        include: { skill: true },
      });
      expect(skills.map((s) => s.skill.name)).toEqual(['Service']);
    });

    it('seeds unread notifications for Tom and Anna', async () => {
      const rows = await prisma.notification.findMany({
        include: { recipient: true },
        orderBy: { createdAt: 'asc' },
      });
      expect(rows.every((r) => r.readAt === null)).toBe(true);
      // Marked dispatched, so the email outbox never mails demo rows on start.
      expect(rows.every((r) => r.emailDispatchedAt !== null)).toBe(true);
      const summary = rows.map((r) => [r.recipient.displayName, r.type]).sort();
      expect(summary).toEqual([
        ['Anna Schmidt', 'OFFER_CREATED'],
        ['Tom Becker', 'ACCEPTANCE_RECEIVED'],
        ['Tom Becker', 'ACCEPTANCE_RECEIVED'],
      ]);
      const anna = rows.find((r) => r.recipient.displayName === 'Anna Schmidt')!;
      expect(anna.payload).toMatchObject({ kind: 'OPEN_SHIFT', role: 'eligible' });
      const tom = rows.filter((r) => r.recipient.displayName === 'Tom Becker');
      expect(tom.map((r) => r.payload)).toEqual([
        expect.objectContaining({ role: 'manager' }),
        expect.objectContaining({ role: 'manager' }),
      ]);
    });

    /** Session cookie for a demo user; each caller passes its own IP (sign-in rate limit). */
    async function signIn(email: string, ip: string): Promise<string> {
      const login = await request(app.getHttpServer())
        .post('/api/auth/sign-in/email')
        .set('Origin', 'http://localhost:5173')
        .set('X-Forwarded-For', ip)
        .send({ email, password: DEMO_PASSWORD })
        .expect(200);
      return (login.headers['set-cookie'] as unknown as string[])
        .map((c) => c.split(';')[0])
        .join('; ');
    }

    it('ranks the L5 give-away by seeded preferences: Lukas 40, Mia 0', async () => {
      const cookie = await signIn('tom@shiftswap.test', '10.9.0.2');
      const org = await prisma.organization.findFirstOrThrow({ where: { name: 'Café Lindenhof' } });
      const give = await prisma.offer.findFirstOrThrow({ where: { kind: 'GIVE_AWAY' } });
      const res = await request(app.getHttpServer())
        .get(`/api/v1/orgs/${org.id}/offers/${give.id}`)
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', cookie)
        .expect(200);
      const detail = res.body as OfferDetailDto;
      const pref = (name: string) =>
        detail.acceptances.find((a) => a.displayName === name)!.score!.breakdown.preference;
      expect(pref('Lukas Wolf')).toBe(40);
      expect(pref('Mia Hoffmann')).toBe(0);
    });

    it('gives Lindenhof members and shifts stable external ids for the sample CSVs', async () => {
      const org = await prisma.organization.findFirstOrThrow({ where: { name: 'Café Lindenhof' } });
      const members = await prisma.membership.findMany({
        where: { organizationId: org.id, externalId: { not: null } },
        orderBy: { externalId: 'asc' },
      });
      expect(members.map((m) => [m.externalId, m.displayName])).toEqual([
        ['E-001', 'Maria Keller'],
        ['E-002', 'Tom Becker'],
        ['E-003', 'Anna Schmidt'],
        ['E-004', 'Lukas Wolf'],
        ['E-005', 'Mia Hoffmann'],
        ['E-006', 'Paul Weber'],
      ]);
      const jonas = await prisma.membership.findFirstOrThrow({
        where: { displayName: 'Jonas Braun' },
      });
      expect(jonas.externalId).toBeNull();
      const shifts = await prisma.shift.findMany({
        where: { organizationId: org.id },
        orderBy: { externalId: 'asc' },
        include: { assignedMembership: true },
      });
      expect(shifts.map((s) => s.externalId)).toEqual([
        'S-1001',
        'S-1002',
        'S-1003',
        'S-1004',
        'S-1005',
        'S-1006',
        'S-1007',
        'S-1008',
        'S-1009',
        'S-1010',
      ]);
      expect(shifts.every((s) => s.source === 'MANUAL')).toBe(true);
      expect(shifts.find((s) => s.externalId === 'S-1007')!.assignedMembership?.displayName).toBe(
        'Tom Becker',
      );
      const seeblick = await prisma.organization.findFirstOrThrow({
        where: { name: 'Hotel Seeblick' },
      });
      expect(
        await prisma.membership.count({
          where: { organizationId: seeblick.id, externalId: { not: null } },
        }),
      ).toBe(0);
      expect(
        await prisma.shift.count({
          where: { organizationId: seeblick.id, externalId: { not: null } },
        }),
      ).toBe(0);
    });

    it('trades: one PROPOSED exchange, Lukas L4 for Mia L2, valid for both', async () => {
      const trade = await prisma.tradeRequest.findFirstOrThrow({
        include: {
          initiator: true,
          counterparty: true,
          initiatorShift: true,
          counterpartyShift: true,
        },
      });
      expect(trade.status).toBe('PROPOSED');
      expect(trade.counterpartyConsentedAt).toBeNull();
      expect(trade.initiator.displayName).toBe('Lukas Wolf');
      expect(trade.counterparty.displayName).toBe('Mia Hoffmann');
      expect(trade.initiatorShift.externalId).toBe('S-1004');
      expect(trade.counterpartyShift.externalId).toBe('S-1002');
      // Proposals change no assignment.
      expect(trade.initiatorShift.assignedMembershipId).toBe(trade.initiatorMembershipId);
      expect(trade.counterpartyShift.assignedMembershipId).toBe(trade.counterpartyMembershipId);
      expect(trade.initiatorShiftVersion).toBe(trade.initiatorShift.version);
      expect(trade.counterpartyShiftVersion).toBe(trade.counterpartyShift.version);
      const firstStart = Math.min(
        trade.initiatorShift.startAt.getTime(),
        trade.counterpartyShift.startAt.getTime(),
      );
      expect(trade.expiresAt.getTime()).toBe(firstStart - DEMO_OFFER_LEAD_MIN * 60_000);
      // Neither shift carries an offer: a shift is in a trade or an offer, never both.
      expect(
        await prisma.offer.count({
          where: { shiftId: { in: [trade.initiatorShiftId, trade.counterpartyShiftId] } },
        }),
      ).toBe(0);

      // The live eligibility re-check (manager review list) passes for both people.
      const cookie = await signIn('tom@shiftswap.test', '10.9.0.3');
      const res = await request(app.getHttpServer())
        .get(`/api/v1/orgs/${trade.organizationId}/trades?scope=review`)
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', cookie)
        .expect(200);
      const review = res.body as TradeReviewDto[];
      expect(review).toHaveLength(1);
      expect(review[0]).toMatchObject({ id: trade.id, status: 'PROPOSED' });
      expect(review[0].recheck).toMatchObject({
        ready: true,
        initiator: { failedRules: [] },
        counterparty: { failedRules: [] },
      });
    });

    it("Mia's opted-in overnight L8: Anna's L9 is a mutual match, Lukas's L10 a potential one", async () => {
      const opted = await prisma.shift.findMany({
        where: { exchangeOpenByMembershipId: { not: null } },
        include: { assignedMembership: true },
        orderBy: { externalId: 'asc' },
      });
      expect(opted.map((s) => [s.externalId, s.assignedMembership?.displayName])).toEqual([
        ['S-1008', 'Mia Hoffmann'],
        ['S-1009', 'Anna Schmidt'],
      ]);
      // Stored as the member who opted in, which is the current owner.
      expect(opted.every((s) => s.exchangeOpenByMembershipId === s.assignedMembershipId)).toBe(
        true,
      );

      const l8 = opted[0];
      const cookie = await signIn('mia@shiftswap.test', '10.9.0.4');
      const res = await request(app.getHttpServer())
        .get(`/api/v1/orgs/${l8.organizationId}/trades/options?shiftId=${l8.id}`)
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', cookie)
        .expect(200);
      const options = res.body as TradeOptionDto[];
      // Fresh seed: Anna's opted-in L9 first, then Lukas's L10 (not opted in). L5 is still in
      // Anna's open give-away, so it is not offered.
      const l10 = await prisma.shift.findFirstOrThrow({ where: { externalId: 'S-1010' } });
      expect(options.map((o) => [o.shift.id, o.ownerName, o.matchType])).toEqual([
        [opted[1].id, 'Anna Schmidt', 'MUTUAL_INTEREST'],
        [l10.id, 'Lukas Wolf', 'POTENTIAL'],
      ]);
      // Mia avoids evenings, so both day shifts are a better fit. (SAME_DURATION is left out: on
      // a DST night the overnight shift is 7 or 9 h.)
      expect(options[0].reasons).toEqual(
        expect.arrayContaining(['COWORKER_INTERESTED', 'BETTER_FIT', 'SCHEDULES_COMPATIBLE']),
      );
      expect(options[1].reasons).toEqual(['BETTER_FIT', 'SCHEDULES_COMPATIBLE']);
      expect(options.flatMap((o) => o.reasons)).not.toContain('AVOID_TIME');
    });

    it('offers: give-away by Anna with Lukas first, open shift by Tom', async () => {
      const give = await prisma.offer.findFirstOrThrow({
        where: { kind: 'GIVE_AWAY' },
        include: { acceptances: { include: { membership: true }, orderBy: { createdAt: 'asc' } } },
      });
      expect(give.status).toBe('OPEN');
      expect(give.acceptances.map((a) => [a.membership.displayName, a.status])).toEqual([
        ['Lukas Wolf', 'PENDING'],
        ['Mia Hoffmann', 'PENDING'],
      ]);
      const shift = await prisma.shift.findUniqueOrThrow({ where: { id: give.shiftId } });
      expect(give.expiresAt.getTime()).toBe(shift.startAt.getTime() - 120 * 60_000);
      const open = await prisma.offer.findFirstOrThrow({
        where: { kind: 'OPEN_SHIFT' },
        include: { createdBy: true },
      });
      expect(open.createdBy.displayName).toBe('Tom Becker');
      expect(open.originalOwnerMembershipId).toBeNull();
      const l3 = await prisma.shift.findUniqueOrThrow({ where: { id: open.shiftId } });
      expect(l3.assignedMembershipId).toBeNull();
    });
  });
});
