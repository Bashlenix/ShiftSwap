import type { INestApplication } from '@nestjs/common';
import type { NotificationType } from '@shiftswap/shared';
import { DateTime } from 'luxon';
import { api, createTestApp, makeMember, makeOrg, type TestCtx } from './helpers/test-app';

type Member = { membershipId: string; cookie?: string };

const TZ = 'Europe/Berlin';
const LEAD_MIN = 120;

let dayCounter = 3;
/** A fresh Berlin-local day (2 days apart) at 10:00, 4 h long: never overlaps or breaks rest. */
function nextSlot(hours = 4) {
  const start = DateTime.now()
    .setZone(TZ)
    .plus({ days: dayCounter })
    .set({ hour: 10, minute: 0, second: 0, millisecond: 0 });
  dayCounter += 2;
  return { startAt: start.toJSDate(), endAt: start.plus({ hours }).toJSDate() };
}

describe('trades API', () => {
  let ctx: TestCtx;
  let app: INestApplication;
  let orgId: string;
  let barSkillId: string;
  let anna: Member;
  let ben: Member;
  let carla: Member;
  let max: Member;
  let orgBId: string;
  let bManager: Member;
  let bShiftId: string;

  const url = (p = '') => `/api/v1/orgs/${orgId}/trades${p}`;

  const makeShift = async (
    assignee: string | null,
    when: { startAt: Date; endAt: Date } = nextSlot(),
    skills: string[] = [barSkillId],
    org = orgId,
  ) =>
    (
      await ctx.prisma.shift.create({
        data: {
          organizationId: org,
          assignedMembershipId: assignee,
          ...when,
          skills: { create: skills.map((skillId) => ({ skillId })) },
        },
      })
    ).id;

  /** Anna's fresh BAR shift and Ben's fresh BAR shift. */
  const pair = async () => ({
    x: await makeShift(anna.membershipId),
    y: await makeShift(ben.membershipId),
  });

  const propose = (who: Member, myShiftId: string, theirShiftId: string) =>
    api(app, who.cookie).post(url()).send({ myShiftId, theirShiftId });

  const proposed = async (myShiftId: string, theirShiftId: string, who: Member = anna) => {
    const res = await propose(who, myShiftId, theirShiftId);
    expect(res.status).toBe(201);
    return res.body as { id: string; version: number; status: string };
  };

  const notificationsFor = async (membershipId: string, type: NotificationType, tradeId: string) =>
    (
      await ctx.prisma.notification.findMany({
        where: { organizationId: orgId, recipientMembershipId: membershipId, type },
      })
    ).filter((n) => (n.payload as { tradeId?: string }).tradeId === tradeId);

  const assignments = async (ids: string[]) =>
    (
      await ctx.prisma.shift.findMany({
        where: { id: { in: ids } },
        select: { id: true, assignedMembershipId: true, version: true },
        orderBy: { id: 'asc' },
      })
    ).map((s) => `${s.id}:${s.assignedMembershipId}:${s.version}`);

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    orgId = (await makeOrg(ctx.prisma, { timezone: TZ, offerLeadTimeMin: LEAD_MIN })).orgId;
    max = await makeMember(ctx, orgId, { accessLevel: 'MANAGER', name: 'Max' });
    anna = await makeMember(ctx, orgId, {
      accessLevel: 'EMPLOYEE',
      name: 'Anna',
      skillNames: ['BAR'],
    });
    ben = await makeMember(ctx, orgId, {
      accessLevel: 'EMPLOYEE',
      name: 'Ben',
      skillNames: ['BAR'],
    });
    carla = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', name: 'Carla' });
    barSkillId = (
      await ctx.prisma.skill.findFirstOrThrow({ where: { organizationId: orgId, name: 'BAR' } })
    ).id;

    orgBId = (await makeOrg(ctx.prisma, { timezone: TZ })).orgId;
    bManager = await makeMember(ctx, orgBId, { accessLevel: 'MANAGER', name: 'B Manager' });
    const bEmp = await makeMember(ctx, orgBId, { accessLevel: 'EMPLOYEE', name: 'B Emp' });
    bShiftId = await makeShift(bEmp.membershipId, nextSlot(), [], orgBId);
  });
  afterAll(async () => {
    await app?.close();
  });

  describe('propose', () => {
    let tradeId: string;
    let x: string;
    let y: string;

    it('Anna proposes her X for Ben’s Y -> 201 PROPOSED, audit, Ben notified', async () => {
      ({ x, y } = await pair());
      const before = await assignments([x, y]);
      const res = await propose(anna, x, y);
      expect(res.status).toBe(201);
      tradeId = res.body.id;
      expect(res.body).toMatchObject({
        status: 'PROPOSED',
        version: 1,
        initiatorMembershipId: anna.membershipId,
        initiatorName: 'Anna',
        counterpartyMembershipId: ben.membershipId,
        counterpartyName: 'Ben',
        counterpartyConsentedAt: null,
        resolutionReason: null,
      });
      expect(res.body.initiatorShift.id).toBe(x);
      expect(res.body.counterpartyShift.id).toBe(y);
      const [sx, sy] = await Promise.all(
        [x, y].map((id) => ctx.prisma.shift.findUniqueOrThrow({ where: { id } })),
      );
      const minStart = Math.min(sx.startAt.getTime(), sy.startAt.getTime());
      expect(new Date(res.body.expiresAt).getTime()).toBe(minStart - LEAD_MIN * 60_000);

      const row = await ctx.prisma.tradeRequest.findUniqueOrThrow({ where: { id: tradeId } });
      expect(row.initiatorShiftVersion).toBe(sx.version);
      expect(row.counterpartyShiftVersion).toBe(sy.version);

      const audit = await ctx.prisma.auditLog.findMany({
        where: { organizationId: orgId, entityId: tradeId },
      });
      expect(audit.map((a) => a.action)).toEqual(['trade.proposed']);
      expect(audit[0].entityType).toBe('trade');
      expect(audit[0].actorMembershipId).toBe(anna.membershipId);
      expect(audit[0].before).toBeNull();
      const auditKeys = Object.keys(audit[0].after as object);
      expect(auditKeys.length).toBeGreaterThan(0);
      for (const k of auditKeys) expect(k.toLowerCase()).not.toMatch(/name|email/);

      const benNotes = await notificationsFor(ben.membershipId, 'TRADE_PROPOSED', tradeId);
      expect(benNotes).toHaveLength(1);
      expect(benNotes[0].payload).toMatchObject({
        tradeId,
        role: 'counterparty',
        initiatorMembershipId: anna.membershipId,
        counterpartyMembershipId: ben.membershipId,
        actorMembershipId: anna.membershipId,
        shiftStartAt: sy.startAt.toISOString(),
        incomingShiftStartAt: sx.startAt.toISOString(),
      });
      expect(await notificationsFor(anna.membershipId, 'TRADE_PROPOSED', tradeId)).toHaveLength(0);
      expect(await notificationsFor(max.membershipId, 'TRADE_PROPOSED', tradeId)).toHaveLength(0);
      expect(await assignments([x, y])).toEqual(before);
    });

    it('same pair again -> 200 with the same trade, no second row', async () => {
      const res = await propose(anna, x, y);
      expect(res.status).toBe(200);
      expect(res.body.id).toBe(tradeId);
      expect(await ctx.prisma.tradeRequest.count({ where: { initiatorShiftId: x } })).toBe(1);
    });

    it('a second trade touching either shift on either side -> 409 TRADE_CONFLICT', async () => {
      const carlaShift = await makeShift(carla.membershipId, nextSlot(), []);
      const annaOther = await makeShift(anna.membershipId);
      const cases = [
        await propose(anna, x, carlaShift), // X again as initiator shift
        await propose(carla, carlaShift, y), // Y again as counterparty shift
        await propose(ben, y, annaOther), // Y as initiator shift (cross column)
        await propose(carla, carlaShift, x), // X as counterparty shift (cross column)
      ];
      for (const res of cases) {
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('TRADE_CONFLICT');
      }
    });

    it('open offer on either shift -> 409 TRADE_CONFLICT', async () => {
      for (const side of ['mine', 'theirs'] as const) {
        const p = await pair();
        const offered = side === 'mine' ? p.x : p.y;
        const owner = side === 'mine' ? anna.membershipId : ben.membershipId;
        await ctx.prisma.offer.create({
          data: {
            organizationId: orgId,
            shiftId: offered,
            kind: 'GIVE_AWAY',
            originalOwnerMembershipId: owner,
            createdByMembershipId: owner,
            expiresAt: new Date(Date.now() + 24 * 3600_000),
          },
        });
        const res = await propose(anna, p.x, p.y);
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('TRADE_CONFLICT');
      }
    });

    it('someone else’s shift as myShiftId -> 403 FORBIDDEN', async () => {
      const p = await pair();
      const res = await propose(anna, p.y, p.x);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('own shift (or an unassigned one) as theirShiftId -> 400; same id twice -> 400', async () => {
      const x1 = await makeShift(anna.membershipId);
      const x2 = await makeShift(anna.membershipId);
      const open = await makeShift(null);
      for (const [mine, theirs] of [
        [x1, x2],
        [x1, open],
        [x1, x1],
      ]) {
        const res = await propose(anna, mine, theirs);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
      }
    });

    it('a deleted shift -> 404', async () => {
      const p = await pair();
      await ctx.prisma.shift.update({ where: { id: p.y }, data: { deletedAt: new Date() } });
      const res = await propose(anna, p.x, p.y);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('a shift inside the lead time -> 409 TRADE_EXPIRED', async () => {
      const start = new Date(Date.now() + 60 * 60_000);
      const soon = await makeShift(anna.membershipId, {
        startAt: start,
        endAt: new Date(start.getTime() + 2 * 3600_000),
      });
      const y2 = await makeShift(ben.membershipId);
      const res = await propose(anna, soon, y2);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('TRADE_EXPIRED');
    });

    it('two identical proposals at once -> one 201, one 200, one row', async () => {
      const p = await pair();
      const results = await Promise.all([propose(anna, p.x, p.y), propose(anna, p.x, p.y)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
      expect(results[0].body.id).toBe(results[1].body.id);
      expect(await ctx.prisma.tradeRequest.count({ where: { initiatorShiftId: p.x } })).toBe(1);
    });

    it('a deactivated counterparty -> 422 TRADE_INELIGIBLE counterparty [NOT_ACTIVE]', async () => {
      const dora = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Dora',
        skillNames: ['BAR'],
      });
      const x1 = await makeShift(anna.membershipId);
      const d = await makeShift(dora.membershipId);
      await ctx.prisma.membership.update({
        where: { id: dora.membershipId },
        data: { status: 'DEACTIVATED' },
      });
      const res = await propose(anna, x1, d);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('TRADE_INELIGIBLE');
      expect(res.body.error.details).toEqual({ initiator: [], counterparty: ['NOT_ACTIVE'] });
      expect(await ctx.prisma.tradeRequest.count({ where: { initiatorShiftId: x1 } })).toBe(0);
    });

    it('a counterparty without a login -> 422 TRADE_INELIGIBLE counterparty [NOT_ACTIVE]', async () => {
      const eva = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Eva',
        skillNames: ['BAR'],
        withLogin: false,
      });
      const x1 = await makeShift(anna.membershipId);
      const e = await makeShift(eva.membershipId);
      const res = await propose(anna, x1, e);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('TRADE_INELIGIBLE');
      expect(res.body.error.details).toEqual({ initiator: [], counterparty: ['NOT_ACTIVE'] });
    });

    it('an org-B shift on either side -> 404; unknown id -> 404; malformed id -> 400', async () => {
      const p = await pair();
      for (const [mine, theirs] of [
        [p.x, bShiftId],
        [bShiftId, p.y],
      ]) {
        const res = await propose(anna, mine, theirs);
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('NOT_FOUND');
      }
      const bad = await api(app, anna.cookie)
        .post(url())
        .send({ myShiftId: 'not-a-uuid', theirShiftId: p.y });
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION_FAILED');
      const unknown = await propose(anna, p.x, '00000000-0000-4000-8000-000000000000');
      expect(unknown.status).toBe(404);
      expect(unknown.body.error.code).toBe('NOT_FOUND');
      expect(
        await api(app, anna.cookie)
          .get(url('/not-a-uuid'))
          .then((r) => r.status),
      ).toBe(404);
    });

    it('Carla lacks BAR -> 422 TRADE_INELIGIBLE counterparty [MISSING_SKILL]', async () => {
      const x1 = await makeShift(anna.membershipId);
      const z = await makeShift(carla.membershipId, nextSlot(), []);
      const res = await propose(anna, x1, z);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('TRADE_INELIGIBLE');
      expect(res.body.error.details).toEqual({ initiator: [], counterparty: ['MISSING_SKILL'] });
      expect(await ctx.prisma.tradeRequest.count({ where: { initiatorShiftId: x1 } })).toBe(0);
    });

    it('Anna unavailable over Y -> 422 initiator [UNAVAILABLE]', async () => {
      const p = await pair();
      const sy = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: p.y } });
      await ctx.prisma.unavailability.create({
        data: {
          organizationId: orgId,
          membershipId: anna.membershipId,
          startAt: sy.startAt,
          endAt: sy.endAt,
        },
      });
      const res = await propose(anna, p.x, p.y);
      expect(res.status).toBe(422);
      expect(res.body.error.details.initiator).toEqual(['UNAVAILABLE']);
      expect(res.body.error.details.counterparty).toEqual([]);
    });

    it('Anna already works during Y -> 422 initiator [OVERLAP]', async () => {
      const p = await pair();
      const sy = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: p.y } });
      await makeShift(anna.membershipId, { startAt: sy.startAt, endAt: sy.endAt }, []);
      const res = await propose(anna, p.x, p.y);
      expect(res.status).toBe(422);
      expect(res.body.error.details.initiator).toContain('OVERLAP');
    });

    it('two colleagues racing for the same shift -> one 201, one 409 TRADE_CONFLICT', async () => {
      const y1 = await makeShift(ben.membershipId, nextSlot(), []);
      const x1 = await makeShift(anna.membershipId, nextSlot(), []);
      const z1 = await makeShift(carla.membershipId, nextSlot(), []);
      const results = await Promise.all([propose(anna, x1, y1), propose(carla, z1, y1)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(results.find((r) => r.status === 409)!.body.error.code).toBe('TRADE_CONFLICT');
      expect(
        await ctx.prisma.tradeRequest.count({
          where: { counterpartyShiftId: y1, status: 'PROPOSED' },
        }),
      ).toBe(1);
    });
  });

  describe('accept / decline / cancel', () => {
    it('Ben accepts -> PENDING, consent set, Anna + Max notified; repeat -> 200', async () => {
      const p = await pair();
      const before = await assignments([p.x, p.y]);
      const t = await proposed(p.x, p.y);

      const own = await api(app, anna.cookie)
        .post(url(`/${t.id}/accept`))
        .send({ version: 1 });
      expect(own.status).toBe(403);
      expect(own.body.error.code).toBe('FORBIDDEN');
      const mgr = await api(app, max.cookie)
        .post(url(`/${t.id}/accept`))
        .send({ version: 1 });
      expect(mgr.status).toBe(403);
      const stranger = await api(app, carla.cookie)
        .post(url(`/${t.id}/accept`))
        .send({ version: 1 });
      expect(stranger.status).toBe(404);
      const stale = await api(app, ben.cookie)
        .post(url(`/${t.id}/accept`))
        .send({ version: 7 });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');

      const res = await api(app, ben.cookie)
        .post(url(`/${t.id}/accept`))
        .send({ version: 1 });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('PENDING_MANAGER_APPROVAL');
      expect(res.body.version).toBe(2);
      expect(res.body.counterpartyConsentedAt).not.toBeNull();

      const again = await api(app, ben.cookie)
        .post(url(`/${t.id}/accept`))
        .send({ version: 1 });
      expect(again.status).toBe(200);
      expect(again.body.status).toBe('PENDING_MANAGER_APPROVAL');
      expect(again.body.version).toBe(2);

      const annaNotes = await notificationsFor(anna.membershipId, 'TRADE_ACCEPTED', t.id);
      expect(annaNotes).toHaveLength(1);
      expect(annaNotes[0].payload).toMatchObject({ role: 'initiator', tradeId: t.id });
      const maxNotes = await notificationsFor(max.membershipId, 'TRADE_ACCEPTED', t.id);
      expect(maxNotes).toHaveLength(1);
      expect(maxNotes[0].payload).toMatchObject({ role: 'manager' });
      expect(await notificationsFor(ben.membershipId, 'TRADE_ACCEPTED', t.id)).toHaveLength(0);

      const audit = await ctx.prisma.auditLog.findMany({
        where: { entityId: t.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(audit.map((a) => a.action)).toEqual(['trade.proposed', 'trade.accepted']);
      expect(await assignments([p.x, p.y])).toEqual(before);
    });

    it('accept after a shift changed -> 409 TRADE_CONFLICT, INVALIDATED committed, parties told', async () => {
      const p = await pair();
      const before = await assignments([p.x, p.y]);
      const t = await proposed(p.x, p.y);
      await ctx.prisma.shift.update({ where: { id: p.y }, data: { version: { increment: 1 } } });
      const changed = await assignments([p.x, p.y]);
      const res = await api(app, ben.cookie)
        .post(url(`/${t.id}/accept`))
        .send({ version: 1 });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('TRADE_CONFLICT');
      const row = await ctx.prisma.tradeRequest.findUniqueOrThrow({ where: { id: t.id } });
      expect(row).toMatchObject({
        status: 'INVALIDATED',
        resolutionReason: 'SHIFT_CHANGED',
        resolvedByMembershipId: ben.membershipId,
        counterpartyConsentedAt: null,
        version: 2,
      });
      expect(await assignments([p.x, p.y])).toEqual(changed);
      expect(changed).not.toEqual(before);
      // Ben is the actor and sees the 409 directly; Anna is told, managers are not (was PROPOSED).
      const notes = await notificationsFor(anna.membershipId, 'TRADE_INVALIDATED', t.id);
      expect(notes).toHaveLength(1);
      expect(notes[0].payload).toMatchObject({ tradeReason: 'SHIFT_CHANGED', role: 'initiator' });
      expect(await notificationsFor(ben.membershipId, 'TRADE_INVALIDATED', t.id)).toHaveLength(0);
      expect(await notificationsFor(max.membershipId, 'TRADE_INVALIDATED', t.id)).toHaveLength(0);
      expect(await notificationsFor(anna.membershipId, 'TRADE_ACCEPTED', t.id)).toHaveLength(0);
      const audit = await ctx.prisma.auditLog.findMany({
        where: { entityId: t.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(audit.map((a) => a.action)).toEqual(['trade.proposed', 'trade.invalidated']);
      // A repeat is a plain INVALID_TRANSITION; the shifts are free for a new trade.
      const again = await api(app, ben.cookie)
        .post(url(`/${t.id}/accept`))
        .send({ version: 2 });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('INVALID_TRANSITION');
      expect((await propose(anna, p.x, p.y)).status).toBe(201);
    });

    it('accept while a shift has an OPEN offer -> 409 TRADE_CONFLICT, trade unchanged', async () => {
      const p = await pair();
      const t = await proposed(p.x, p.y);
      // Created directly: the offer-side guard against active trades arrives in Task 7.
      await ctx.prisma.offer.create({
        data: {
          organizationId: orgId,
          shiftId: p.x,
          kind: 'GIVE_AWAY',
          originalOwnerMembershipId: anna.membershipId,
          createdByMembershipId: anna.membershipId,
          expiresAt: new Date(Date.now() + 24 * 3600_000),
        },
      });
      const res = await api(app, ben.cookie)
        .post(url(`/${t.id}/accept`))
        .send({ version: 1 });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('TRADE_CONFLICT');
      const row = await ctx.prisma.tradeRequest.findUniqueOrThrow({ where: { id: t.id } });
      expect(row.status).toBe('PROPOSED');
      expect(row.version).toBe(1);
      expect(await notificationsFor(anna.membershipId, 'TRADE_ACCEPTED', t.id)).toHaveLength(0);
    });

    it('accept when no longer eligible -> 422 TRADE_INELIGIBLE, trade unchanged', async () => {
      const p = await pair();
      const t = await proposed(p.x, p.y);
      const sx = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: p.x } });
      await ctx.prisma.unavailability.create({
        data: {
          organizationId: orgId,
          membershipId: ben.membershipId,
          startAt: sx.startAt,
          endAt: sx.endAt,
        },
      });
      const res = await api(app, ben.cookie)
        .post(url(`/${t.id}/accept`))
        .send({ version: 1 });
      expect(res.status).toBe(422);
      expect(res.body.error.details).toEqual({ initiator: [], counterparty: ['UNAVAILABLE'] });
      const row = await ctx.prisma.tradeRequest.findUniqueOrThrow({ where: { id: t.id } });
      expect(row.status).toBe('PROPOSED');
    });

    it('Ben declines -> DECLINED, Anna notified; repeat -> 200; shifts unchanged', async () => {
      const p = await pair();
      const before = await assignments([p.x, p.y]);
      const t = await proposed(p.x, p.y);
      const own = await api(app, anna.cookie)
        .post(url(`/${t.id}/decline`))
        .send({ version: 1 });
      expect(own.status).toBe(403);
      const res = await api(app, ben.cookie)
        .post(url(`/${t.id}/decline`))
        .send({ version: 1 });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'DECLINED', resolutionReason: 'DECLINED' });
      expect(res.body.resolvedAt).not.toBeNull();
      const again = await api(app, ben.cookie)
        .post(url(`/${t.id}/decline`))
        .send({ version: 1 });
      expect(again.status).toBe(200);
      expect(again.body.status).toBe('DECLINED');
      expect(await notificationsFor(anna.membershipId, 'TRADE_DECLINED', t.id)).toHaveLength(1);
      expect(await notificationsFor(max.membershipId, 'TRADE_DECLINED', t.id)).toHaveLength(0);
      // Accept after decline -> INVALID_TRANSITION.
      const late = await api(app, ben.cookie)
        .post(url(`/${t.id}/accept`))
        .send({ version: 2 });
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('INVALID_TRANSITION');
      // The shifts are free again: a new trade on the same pair is allowed.
      expect((await propose(anna, p.x, p.y)).status).toBe(201);
      expect(await assignments([p.x, p.y])).toEqual(before);
    });

    it('Ben withdraws consent on a PENDING trade -> DECLINED, Anna + managers notified', async () => {
      const p = await pair();
      const before = await assignments([p.x, p.y]);
      const t = await proposed(p.x, p.y);
      const accepted = await api(app, ben.cookie)
        .post(url(`/${t.id}/accept`))
        .send({ version: 1 });
      expect(accepted.status).toBe(200);
      const own = await api(app, anna.cookie)
        .post(url(`/${t.id}/decline`))
        .send({ version: 2 });
      expect(own.status).toBe(403);
      const res = await api(app, ben.cookie)
        .post(url(`/${t.id}/decline`))
        .send({ version: 2 });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'DECLINED',
        resolutionReason: 'DECLINED',
        version: 3,
      });
      expect(res.body.counterpartyConsentedAt).not.toBeNull();
      const again = await api(app, ben.cookie)
        .post(url(`/${t.id}/decline`))
        .send({ version: 2 });
      expect(again.status).toBe(200);
      expect(again.body.version).toBe(3);

      expect(await notificationsFor(anna.membershipId, 'TRADE_DECLINED', t.id)).toHaveLength(1);
      const maxNotes = await notificationsFor(max.membershipId, 'TRADE_DECLINED', t.id);
      expect(maxNotes).toHaveLength(1);
      expect(maxNotes[0].payload).toMatchObject({ role: 'manager', tradeId: t.id });
      expect(await notificationsFor(ben.membershipId, 'TRADE_DECLINED', t.id)).toHaveLength(0);
      const audit = await ctx.prisma.auditLog.findMany({
        where: { entityId: t.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(audit.map((a) => a.action)).toEqual([
        'trade.proposed',
        'trade.accepted',
        'trade.declined',
      ]);
      const review = await api(app, max.cookie).get(url('?scope=review'));
      expect(review.body.map((r: { id: string }) => r.id)).not.toContain(t.id);
      expect(await assignments([p.x, p.y])).toEqual(before);
    });

    it('Anna cancels a PROPOSED trade -> CANCELLED, Ben notified, managers not', async () => {
      const p = await pair();
      const before = await assignments([p.x, p.y]);
      const t = await proposed(p.x, p.y);
      const wrong = await api(app, ben.cookie)
        .post(url(`/${t.id}/cancel`))
        .send({ version: 1 });
      expect(wrong.status).toBe(403);
      const res = await api(app, anna.cookie)
        .post(url(`/${t.id}/cancel`))
        .send({ version: 1 });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'CANCELLED', resolutionReason: 'WITHDRAWN' });
      const again = await api(app, anna.cookie)
        .post(url(`/${t.id}/cancel`))
        .send({ version: 1 });
      expect(again.status).toBe(200);
      expect(await notificationsFor(ben.membershipId, 'TRADE_CANCELLED', t.id)).toHaveLength(1);
      expect(await notificationsFor(max.membershipId, 'TRADE_CANCELLED', t.id)).toHaveLength(0);
      expect(await assignments([p.x, p.y])).toEqual(before);
    });

    it('Anna cancels a PENDING trade -> CANCELLED, Ben + managers notified', async () => {
      const p = await pair();
      const before = await assignments([p.x, p.y]);
      const t = await proposed(p.x, p.y);
      expect(
        (
          await api(app, ben.cookie)
            .post(url(`/${t.id}/accept`))
            .send({ version: 1 })
        ).status,
      ).toBe(200);
      const res = await api(app, anna.cookie)
        .post(url(`/${t.id}/cancel`))
        .send({ version: 2 });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('CANCELLED');
      const maxNotes = await notificationsFor(max.membershipId, 'TRADE_CANCELLED', t.id);
      expect(maxNotes).toHaveLength(1);
      expect(maxNotes[0].payload).toMatchObject({ role: 'manager' });
      expect(await notificationsFor(ben.membershipId, 'TRADE_CANCELLED', t.id)).toHaveLength(1);
      const audit = await ctx.prisma.auditLog.findMany({
        where: { entityId: t.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(audit.map((a) => a.action)).toEqual([
        'trade.proposed',
        'trade.accepted',
        'trade.cancelled',
      ]);
      expect(await assignments([p.x, p.y])).toEqual(before);
    });

    it('body without a version -> 400; unknown id -> 404', async () => {
      const p = await pair();
      const t = await proposed(p.x, p.y);
      expect(
        (
          await api(app, ben.cookie)
            .post(url(`/${t.id}/accept`))
            .send({})
        ).status,
      ).toBe(400);
      const unknown = await api(app, ben.cookie)
        .post(url('/00000000-0000-4000-8000-000000000000/accept'))
        .send({ version: 1 });
      expect(unknown.status).toBe(404);
    });
  });

  describe('reads', () => {
    let tradeId: string;

    beforeAll(async () => {
      const p = await pair();
      tradeId = (await proposed(p.x, p.y)).id;
    });

    it('Anna and Ben see it in scope=mine (newest first); Carla does not', async () => {
      for (const who of [anna, ben]) {
        const res = await api(app, who.cookie).get(url('?scope=mine'));
        expect(res.status).toBe(200);
        const ids = res.body.map((t: { id: string }) => t.id);
        expect(ids).toContain(tradeId);
        const created = res.body.map((t: { createdAt: string }) => t.createdAt);
        expect([...created].sort().reverse()).toEqual(created);
      }
      const carlaList = await api(app, carla.cookie).get(url('?scope=mine'));
      expect(carlaList.body.map((t: { id: string }) => t.id)).not.toContain(tradeId);
    });

    it('scope=mine keeps an old active trade even with more finished trades than the limit', async () => {
      const dora = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Dora',
        skillNames: ['BAR'],
      });
      const eli = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Eli',
        skillNames: ['BAR'],
      });
      const dx = await makeShift(dora.membershipId);
      const ey = await makeShift(eli.membershipId);
      const active = await proposed(dx, ey, dora);
      await ctx.prisma.tradeRequest.update({
        where: { id: active.id },
        data: { createdAt: new Date(Date.now() - 30 * 24 * 3600_000) },
      });
      const fx = await makeShift(dora.membershipId);
      const fy = await makeShift(eli.membershipId);
      const now = Date.now();
      await ctx.prisma.tradeRequest.createMany({
        data: Array.from({ length: 55 }, (_, i) => ({
          organizationId: orgId,
          initiatorMembershipId: dora.membershipId,
          counterpartyMembershipId: eli.membershipId,
          initiatorShiftId: fx,
          counterpartyShiftId: fy,
          initiatorShiftVersion: 1,
          counterpartyShiftVersion: 1,
          status: 'DECLINED' as const,
          resolutionReason: 'DECLINED',
          resolvedAt: new Date(now - i * 1000),
          expiresAt: new Date(now + 24 * 3600_000),
          initiatorConsentedAt: new Date(now - i * 1000),
          createdAt: new Date(now - i * 1000),
        })),
      });
      for (const who of [dora, eli]) {
        const res = await api(app, who.cookie).get(url('?scope=mine'));
        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(50);
        const ids = res.body.map((t: { id: string }) => t.id);
        expect(ids).toContain(active.id);
        expect(res.body.filter((t: { status: string }) => t.status === 'DECLINED')).toHaveLength(
          49,
        );
        const created = res.body.map((t: { createdAt: string }) => t.createdAt);
        expect([...created].sort().reverse()).toEqual(created);
      }
    });

    it('GET /:id: parties and managers 200, Carla 404', async () => {
      for (const who of [anna, ben, max]) {
        const res = await api(app, who.cookie).get(url(`/${tradeId}`));
        expect(res.status).toBe(200);
        expect(res.body.id).toBe(tradeId);
      }
      expect((await api(app, carla.cookie).get(url(`/${tradeId}`))).status).toBe(404);
    });

    it('scope=review: employee 403, manager sees active trades; bad scope 400', async () => {
      expect((await api(app, anna.cookie).get(url('?scope=review'))).status).toBe(403);
      const res = await api(app, max.cookie).get(url('?scope=review'));
      expect(res.status).toBe(200);
      expect(res.body.map((t: { id: string }) => t.id)).toContain(tradeId);
      expect(
        res.body.every((t: { status: string }) =>
          ['PROPOSED', 'PENDING_MANAGER_APPROVAL'].includes(t.status),
        ),
      ).toBe(true);
      expect((await api(app, max.cookie).get(url('?scope=bogus'))).status).toBe(400);
    });

    it('org-B manager -> 404 (on org A and on own org with an org-A trade id)', async () => {
      expect((await api(app, bManager.cookie).get(url(`/${tradeId}`))).status).toBe(404);
      const own = await api(app, bManager.cookie).get(`/api/v1/orgs/${orgBId}/trades/${tradeId}`);
      expect(own.status).toBe(404);
      const accept = await api(app, bManager.cookie)
        .post(`/api/v1/orgs/${orgBId}/trades/${tradeId}/accept`)
        .send({ version: 1 });
      expect(accept.status).toBe(404);
    });
  });

  describe('from a recommended option to a swap', () => {
    /** Two fresh colleagues, so the only schedules involved are the two shifts below. */
    const setup = async (tag: string) => {
      const emp = (name: string) =>
        makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', name, skillNames: ['BAR'] });
      const nina = await emp(`Nina ${tag}`);
      const olga = await emp(`Olga ${tag}`);
      const day = (days: number) =>
        DateTime.now()
          .setZone(TZ)
          .plus({ days })
          .set({ hour: 10, minute: 0, second: 0, millisecond: 0 });
      const slotAt = (days: number) => ({
        startAt: day(days).toJSDate(),
        endAt: day(days).plus({ hours: 4 }).toJSDate(),
      });
      const x = await makeShift(nina.membershipId, slotAt(2));
      const y = await makeShift(olga.membershipId, slotAt(3));
      // Opt-in adds a fixed bonus, so Olga's shift is the first option whatever else is in the org.
      await ctx.prisma.shift.update({
        where: { id: y },
        data: { exchangeOpenByMembershipId: olga.membershipId },
      });
      const res = await api(app, nina.cookie).get(url(`/options?shiftId=${x}`));
      expect(res.status).toBe(200);
      const first = (res.body as { shift: { id: string }; matchType: string }[])[0];
      expect(first).toMatchObject({ shift: { id: y }, matchType: 'MUTUAL_INTEREST' });
      return { nina, olga, x, y, first, emp, slotAt };
    };

    it('propose from the first option -> accept -> approve swaps only at approval', async () => {
      const { nina, olga, x, y, first, emp, slotAt } = await setup('flow');
      const before = await assignments([x, y]);

      const proposal = await propose(nina, x, first.shift.id);
      expect(proposal.status).toBe(201);
      expect(proposal.body.status).toBe('PROPOSED');
      expect(await assignments([x, y])).toEqual(before);

      const accepted = await api(app, olga.cookie)
        .post(url(`/${proposal.body.id}/accept`))
        .send({ version: proposal.body.version });
      expect(accepted.status).toBe(200);
      expect(accepted.body.status).toBe('PENDING_MANAGER_APPROVAL');
      expect(await assignments([x, y])).toEqual(before);

      const approved = await api(app, max.cookie)
        .post(url(`/${proposal.body.id}/approve`))
        .send({ version: accepted.body.version });
      expect(approved.status).toBe(200);
      expect(approved.body.status).toBe('APPROVED');
      const [rx, ry] = await Promise.all(
        [x, y].map((id) => ctx.prisma.shift.findUniqueOrThrow({ where: { id } })),
      );
      expect(rx.assignedMembershipId).toBe(olga.membershipId);
      expect(ry.assignedMembershipId).toBe(nina.membershipId);

      // Olga's opt-in does not travel with the shift: for Nina, its new owner, it is off.
      const ninaShifts = await api(app, nina.cookie).get(
        `/api/v1/orgs/${orgId}/shifts?mine=true&from=${new Date().toISOString()}&to=${new Date(Date.now() + 14 * 86_400_000).toISOString()}`,
      );
      expect(ninaShifts.status).toBe(200);
      expect(
        (ninaShifts.body as { id: string; openToExchange: boolean }[]).find((s) => s.id === y),
      ).toMatchObject({ openToExchange: false });

      // A third colleague asking for options: y is no longer a mutual-interest match (it was the
      // only opted-in shift in the org, so no option at all carries the label).
      const pia = await emp('Pia flow');
      const z = await makeShift(pia.membershipId, slotAt(4));
      const options = await api(app, pia.cookie).get(url(`/options?shiftId=${z}`));
      expect(options.status).toBe(200);
      const list = options.body as { shift: { id: string }; matchType: string }[];
      expect(list.length).toBeGreaterThan(0);
      expect(list.filter((o) => o.matchType === 'MUTUAL_INTEREST')).toEqual([]);
    });

    it('a recommended shift the coworker offers as give-away meanwhile -> 409 TRADE_CONFLICT, nothing changes', async () => {
      const { nina, olga, x, y, first } = await setup('stale');
      const before = await assignments([x, y]);
      await ctx.prisma.offer.create({
        data: {
          organizationId: orgId,
          shiftId: y,
          kind: 'GIVE_AWAY',
          originalOwnerMembershipId: olga.membershipId,
          createdByMembershipId: olga.membershipId,
          expiresAt: new Date(Date.now() + 24 * 3600_000),
        },
      });
      const res = await propose(nina, x, first.shift.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('TRADE_CONFLICT');
      expect(await assignments([x, y])).toEqual(before);
      expect(await ctx.prisma.tradeRequest.count({ where: { initiatorShiftId: x } })).toBe(0);
    });
  });
});
