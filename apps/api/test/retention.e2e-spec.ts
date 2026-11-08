import { DateTime } from 'luxon';
import type { TradeStatus } from '../src/generated/prisma/client';
import { RetentionError, RetentionService } from '../src/retention/retention.service';
import { createTestApp, makeMember, makeOrg, type TestCtx } from './helpers/test-app';

describe('retention purge (SDD §27)', () => {
  let ctx: TestCtx;
  let retention: RetentionService;
  // Fixed and in the past: every row other specs leave in the shared DB is newer than the cutoffs,
  // so the global purge only ever touches this file's rows. All fixture timestamps are explicit.
  const now = new Date('2001-06-15T12:00:00.000Z');
  const utc = DateTime.fromJSDate(now, { zone: 'utc' });
  const shiftCutoff = utc.minus({ months: 24 }).toJSDate();
  const notifCutoff = utc.minus({ days: 90 }).toJSDate();
  const unavailCutoff = utc.minus({ days: 30 }).toJSDate();
  const before = (d: Date) => new Date(d.getTime() - 1);

  beforeAll(async () => {
    ctx = await createTestApp();
    retention = ctx.app.get(RetentionService);
    // Clears anything a previous (aborted) run left behind, so the exact counts below hold.
    await retention.purge(now);
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  /** One shift with skill row, offer and acceptance, ending at `endAt`. */
  async function seedShift(
    orgId: string,
    owner: string,
    other: string,
    endAt: Date,
    deletedAt: Date | null = null,
  ) {
    const startAt = new Date(endAt.getTime() - 3_600_000);
    const skill = await ctx.prisma.skill.create({
      data: { organizationId: orgId, name: `s-${Math.random()}` },
    });
    const shift = await ctx.prisma.shift.create({
      data: {
        organizationId: orgId,
        startAt,
        endAt,
        assignedMembershipId: owner,
        deletedAt,
        skills: { create: { skillId: skill.id } },
      },
    });
    const offer = await ctx.prisma.offer.create({
      data: {
        organizationId: orgId,
        shiftId: shift.id,
        kind: 'GIVE_AWAY',
        status: 'EXPIRED',
        originalOwnerMembershipId: owner,
        createdByMembershipId: owner,
        expiresAt: startAt,
      },
    });
    await ctx.prisma.acceptance.create({
      data: {
        organizationId: orgId,
        offerId: offer.id,
        membershipId: other,
        status: 'NOT_SELECTED',
      },
    });
    return shift.id;
  }

  it('purges only rows strictly older than the cutoffs, globally, and is idempotent', async () => {
    const orgs = [await makeOrg(ctx.prisma), await makeOrg(ctx.prisma)];
    const keptShifts: string[] = [];
    const goneShifts: string[] = [];
    const keptNotifs: string[] = [];
    const keptUnavail: string[] = [];
    const keptAudit: bigint[] = [];
    const keptTrades: string[] = [];

    for (const { orgId } of orgs) {
      const a = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', withLogin: false });
      const b = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', withLogin: false });
      const gone1 = await seedShift(orgId, a.membershipId, b.membershipId, before(shiftCutoff));
      const gone2 = await seedShift(
        orgId,
        a.membershipId,
        b.membershipId,
        before(shiftCutoff),
        now,
      );
      const kept = await seedShift(orgId, a.membershipId, b.membershipId, shiftCutoff);
      goneShifts.push(gone1, gone2);
      keptShifts.push(kept);

      // Trades: a purged shift on either side takes the trade with it, whatever its status;
      // a trade between two kept shifts stays.
      const keptBare = await ctx.prisma.shift.create({
        data: {
          organizationId: orgId,
          startAt: new Date(shiftCutoff.getTime() + 3_600_000),
          endAt: new Date(shiftCutoff.getTime() + 7_200_000),
          assignedMembershipId: b.membershipId,
        },
      });
      const trade = (initiatorShiftId: string, counterpartyShiftId: string, status: TradeStatus) =>
        ctx.prisma.tradeRequest.create({
          data: {
            organizationId: orgId,
            initiatorMembershipId: a.membershipId,
            counterpartyMembershipId: b.membershipId,
            initiatorShiftId,
            counterpartyShiftId,
            initiatorShiftVersion: 1,
            counterpartyShiftVersion: 1,
            status,
            expiresAt: shiftCutoff,
          },
        });
      await trade(gone1, kept, 'EXPIRED');
      await trade(kept, gone2, 'PROPOSED');
      keptTrades.push((await trade(kept, keptBare.id, 'APPROVED')).id);

      const audit = (createdAt: Date) =>
        ctx.prisma.auditLog.create({
          data: {
            organizationId: orgId,
            actorMembershipId: a.membershipId,
            action: 'x',
            entityType: 'Shift',
            entityId: 'e',
            createdAt,
          },
        });
      await audit(before(shiftCutoff));
      keptAudit.push((await audit(shiftCutoff)).id);

      const notif = (createdAt: Date) =>
        ctx.prisma.notification.create({
          data: {
            organizationId: orgId,
            recipientMembershipId: a.membershipId,
            type: 'OFFER_CREATED',
            payload: {},
            createdAt,
            emailDispatchedAt: null,
          },
        });
      await notif(before(notifCutoff));
      keptNotifs.push((await notif(notifCutoff)).id);

      const unavail = (endAt: Date) =>
        ctx.prisma.unavailability.create({
          data: {
            organizationId: orgId,
            membershipId: a.membershipId,
            startAt: new Date(endAt.getTime() - 3_600_000),
            endAt,
          },
        });
      await unavail(before(unavailCutoff));
      keptUnavail.push((await unavail(unavailCutoff)).id);
    }

    const counts = await retention.purge(now);
    expect(counts).toEqual({
      shifts: 4,
      trades: 4,
      offers: 4,
      acceptances: 4,
      auditLogs: 2,
      notifications: 2,
      unavailabilities: 2,
    });

    expect(await ctx.prisma.shift.count({ where: { id: { in: goneShifts } } })).toBe(0);
    expect(await ctx.prisma.shift.count({ where: { id: { in: keptShifts } } })).toBe(2);
    expect(await ctx.prisma.offer.count({ where: { shiftId: { in: keptShifts } } })).toBe(2);
    expect(
      await ctx.prisma.acceptance.count({ where: { offer: { shiftId: { in: keptShifts } } } }),
    ).toBe(2);
    expect(await ctx.prisma.shiftSkill.count({ where: { shiftId: { in: goneShifts } } })).toBe(0);
    expect(await ctx.prisma.shiftSkill.count({ where: { shiftId: { in: keptShifts } } })).toBe(2);
    expect(await ctx.prisma.auditLog.count({ where: { id: { in: keptAudit } } })).toBe(2);
    expect(await ctx.prisma.notification.count({ where: { id: { in: keptNotifs } } })).toBe(2);
    expect(await ctx.prisma.unavailability.count({ where: { id: { in: keptUnavail } } })).toBe(2);

    expect(await ctx.prisma.tradeRequest.count({ where: { id: { in: keptTrades } } })).toBe(2);
    expect(
      await ctx.prisma.tradeRequest.count({
        where: {
          OR: [
            { initiatorShiftId: { in: goneShifts } },
            { counterpartyShiftId: { in: goneShifts } },
          ],
        },
      }),
    ).toBe(0);

    expect(await retention.purge(now)).toEqual({
      shifts: 0,
      trades: 0,
      offers: 0,
      acceptances: 0,
      auditLogs: 0,
      notifications: 0,
      unavailabilities: 0,
    });
  });

  it('keeps purging the other categories when the shift category fails', async () => {
    const { orgId } = await makeOrg(ctx.prisma);
    const m = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', withLogin: false });
    const audit = await ctx.prisma.auditLog.create({
      data: {
        organizationId: orgId,
        actorMembershipId: m.membershipId,
        action: 'x',
        entityType: 'Shift',
        entityId: 'e',
        createdAt: before(shiftCutoff),
      },
    });
    const notif = await ctx.prisma.notification.create({
      data: {
        organizationId: orgId,
        recipientMembershipId: m.membershipId,
        type: 'OFFER_CREATED',
        payload: {},
        createdAt: before(notifCutoff),
      },
    });
    const unavail = await ctx.prisma.unavailability.create({
      data: {
        organizationId: orgId,
        membershipId: m.membershipId,
        startAt: new Date(before(unavailCutoff).getTime() - 3_600_000),
        endAt: before(unavailCutoff),
      },
    });

    const other = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', withLogin: false });
    await seedShift(orgId, m.membershipId, other.membershipId, before(shiftCutoff));
    const spy = jest
      .spyOn(ctx.prisma, '$transaction')
      .mockRejectedValueOnce(new TypeError('boom') as never);
    await expect(retention.purge(now)).rejects.toBeInstanceOf(AggregateError);
    spy.mockRestore();
    // Leave no old shift behind for later runs.
    await retention.purge(now);

    expect(await ctx.prisma.auditLog.count({ where: { id: audit.id } })).toBe(0);
    expect(await ctx.prisma.notification.count({ where: { id: notif.id } })).toBe(0);
    expect(await ctx.prisma.unavailability.count({ where: { id: unavail.id } })).toBe(0);
  });

  it('counts a batch only after its transaction commits', async () => {
    const { orgId } = await makeOrg(ctx.prisma);
    const m = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', withLogin: false });
    const other = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', withLogin: false });
    await seedShift(orgId, m.membershipId, other.membershipId, before(shiftCutoff));
    const real = ctx.prisma.$transaction.bind(ctx.prisma) as (
      fn: (tx: unknown) => Promise<unknown>,
    ) => Promise<unknown>;
    // The batch's work runs, then the transaction rolls back.
    const spy = jest.spyOn(ctx.prisma, '$transaction').mockImplementationOnce((async (
      fn: (tx: unknown) => Promise<unknown>,
    ) =>
      real(async (tx) => {
        await fn(tx);
        throw new Error('rolled back');
      })) as never);
    let thrown: unknown;
    try {
      await retention.purge(now);
    } catch (err) {
      thrown = err;
    }
    spy.mockRestore();
    expect(thrown).toBeInstanceOf(RetentionError);
    expect((thrown as RetentionError).counts).toMatchObject({
      shifts: 0,
      offers: 0,
      acceptances: 0,
    });
    // Leave no old shift behind for later runs.
    await retention.purge(now);
  });
});
