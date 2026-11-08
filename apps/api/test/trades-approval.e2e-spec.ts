import type { INestApplication } from '@nestjs/common';
import type { NotificationType } from '@shiftswap/shared';
import { DateTime } from 'luxon';
import { AuditService } from '../src/audit/audit.service';
import { TradesService } from '../src/trades/trades.service';
import { api, createTestApp, makeMember, makeOrg, type TestCtx } from './helpers/test-app';

type Member = { membershipId: string; cookie?: string };

const TZ = 'Europe/Berlin';
const LEAD_MIN = 120;

let dayCounter = 3;
/** A fresh Berlin-local day (4 days apart) at 10:00, 4 h long: never overlaps or breaks rest. */
function nextSlot(hours = 4) {
  const start = DateTime.now()
    .setZone(TZ)
    .plus({ days: dayCounter })
    .set({ hour: 10, minute: 0, second: 0, millisecond: 0 });
  dayCounter += 4;
  return { startAt: start.toJSDate(), endAt: start.plus({ hours }).toJSDate() };
}

describe('trades API: approve and reject', () => {
  let ctx: TestCtx;
  let app: INestApplication;
  let orgId: string;
  let barSkillId: string;
  let anna: Member;
  let ben: Member;
  let max: Member;
  let mia: Member;
  let bManager: Member;
  let orgBId: string;

  const url = (p = '', org = orgId) => `/api/v1/orgs/${org}/trades${p}`;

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

  /** Proposed by `from`, accepted by `to`: a PENDING_MANAGER_APPROVAL trade at version 2. */
  const pendingTrade = async (
    opts: {
      from?: Member;
      to?: Member;
      x?: string;
      y?: string;
      org?: string;
    } = {},
  ) => {
    const from = opts.from ?? anna;
    const to = opts.to ?? ben;
    const org = opts.org ?? orgId;
    const x = opts.x ?? (await makeShift(from.membershipId));
    const y = opts.y ?? (await makeShift(to.membershipId));
    const proposed = await api(app, from.cookie)
      .post(url('', org))
      .send({ myShiftId: x, theirShiftId: y });
    expect(proposed.status).toBe(201);
    const accepted = await api(app, to.cookie)
      .post(url(`/${proposed.body.id}/accept`, org))
      .send({ version: 1 });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ status: 'PENDING_MANAGER_APPROVAL', version: 2 });
    return { id: proposed.body.id as string, x, y };
  };

  const approve = (who: Member, tradeId: string, version = 2, org = orgId) =>
    api(app, who.cookie)
      .post(url(`/${tradeId}/approve`, org))
      .send({ version });
  const reject = (who: Member, tradeId: string, version = 2, org = orgId) =>
    api(app, who.cookie)
      .post(url(`/${tradeId}/reject`, org))
      .send({ version });

  const trade = (id: string) => ctx.prisma.tradeRequest.findUniqueOrThrow({ where: { id } });

  const notificationsFor = async (membershipId: string, type: NotificationType, tradeId: string) =>
    (
      await ctx.prisma.notification.findMany({
        where: { recipientMembershipId: membershipId, type },
      })
    ).filter((n) => (n.payload as { tradeId?: string }).tradeId === tradeId);

  /** `id:assignee:version` per shift, ordered by id. */
  const assignments = async (ids: string[]) =>
    (
      await ctx.prisma.shift.findMany({
        where: { id: { in: ids } },
        select: { id: true, assignedMembershipId: true, version: true },
        orderBy: { id: 'asc' },
      })
    ).map((s) => `${s.id}:${s.assignedMembershipId}:${s.version}`);

  const auditActions = async (entityId: string) =>
    (
      await ctx.prisma.auditLog.findMany({
        where: { entityId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
    ).map((a) => a.action);

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    orgId = (await makeOrg(ctx.prisma, { timezone: TZ, offerLeadTimeMin: LEAD_MIN })).orgId;
    max = await makeMember(ctx, orgId, { accessLevel: 'MANAGER', name: 'Max' });
    mia = await makeMember(ctx, orgId, { accessLevel: 'ADMIN', name: 'Mia' });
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
    barSkillId = (
      await ctx.prisma.skill.findFirstOrThrow({ where: { organizationId: orgId, name: 'BAR' } })
    ).id;
    orgBId = (await makeOrg(ctx.prisma, { timezone: TZ })).orgId;
    bManager = await makeMember(ctx, orgBId, { accessLevel: 'MANAGER', name: 'B Manager' });
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await app?.close();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('approve', () => {
    it('swaps both shifts: APPROVED, versions +1, audit, both notified, schedules updated', async () => {
      const t = await pendingTrade();
      const [sx0, sy0] = await Promise.all(
        [t.x, t.y].map((id) => ctx.prisma.shift.findUniqueOrThrow({ where: { id } })),
      );

      const res = await approve(max, t.id);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: t.id, status: 'APPROVED', version: 3 });
      expect(res.body.resolvedAt).not.toBeNull();
      expect(res.body.resolutionReason).toBeNull();
      const row = await trade(t.id);
      expect(row.resolvedByMembershipId).toBe(max.membershipId);
      expect(row.resolvedAt).not.toBeNull();

      const [sx, sy] = await Promise.all(
        [t.x, t.y].map((id) => ctx.prisma.shift.findUniqueOrThrow({ where: { id } })),
      );
      expect(sx.assignedMembershipId).toBe(ben.membershipId);
      expect(sy.assignedMembershipId).toBe(anna.membershipId);
      expect(sx.version).toBe(sx0.version + 1);
      expect(sy.version).toBe(sy0.version + 1);

      expect(await auditActions(t.id)).toEqual([
        'trade.proposed',
        'trade.accepted',
        'trade.approved',
      ]);
      const approved = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { entityId: t.id, action: 'trade.approved' },
      });
      expect(approved.actorMembershipId).toBe(max.membershipId);
      expect(approved.metadata).toMatchObject({ selfApproved: false });
      expect(approved.after).toMatchObject({ status: 'APPROVED' });
      for (const [shift, from, to] of [
        [sx0, anna, ben],
        [sy0, ben, anna],
      ] as const) {
        const logs = await ctx.prisma.auditLog.findMany({
          where: { entityId: shift.id, action: 'shift.updated' },
        });
        expect(logs).toHaveLength(1);
        expect(logs[0].entityType).toBe('shift');
        expect(logs[0].actorMembershipId).toBe(max.membershipId);
        expect(logs[0].before).toMatchObject({
          assignedMembershipId: from.membershipId,
          version: shift.version,
        });
        expect(logs[0].after).toMatchObject({
          assignedMembershipId: to.membershipId,
          version: shift.version + 1,
        });
        expect(logs[0].metadata).toMatchObject({ tradeId: t.id });
      }

      const annaNotes = await notificationsFor(anna.membershipId, 'TRADE_APPROVED', t.id);
      const benNotes = await notificationsFor(ben.membershipId, 'TRADE_APPROVED', t.id);
      expect(annaNotes).toHaveLength(1);
      expect(benNotes).toHaveLength(1);
      expect(annaNotes[0].payload).toMatchObject({ role: 'initiator', tradeId: t.id });
      expect(benNotes[0].payload).toMatchObject({ role: 'counterparty', tradeId: t.id });
      expect(await notificationsFor(mia.membershipId, 'TRADE_APPROVED', t.id)).toHaveLength(0);

      const from = new Date(Math.min(sx.startAt.getTime(), sy.startAt.getTime()) - 86_400_000);
      const to = new Date(Math.max(sx.endAt.getTime(), sy.endAt.getTime()) + 86_400_000);
      const range = `?from=${from.toISOString()}&to=${to.toISOString()}&mine=true`;
      const mine = async (who: Member) =>
        (await api(app, who.cookie).get(`/api/v1/orgs/${orgId}/shifts${range}`)).body.map(
          (s: { id: string }) => s.id,
        );
      const annaShifts = await mine(anna);
      const benShifts = await mine(ben);
      expect(annaShifts).toContain(t.y);
      expect(annaShifts).not.toContain(t.x);
      expect(benShifts).toContain(t.x);
      expect(benShifts).not.toContain(t.y);

      // Repeat by the same manager: 200, nothing swapped back.
      const again = await approve(max, t.id);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ status: 'APPROVED', version: 3 });
      expect(await assignments([t.x, t.y])).toEqual(
        [
          `${sx.id}:${sx.assignedMembershipId}:${sx.version}`,
          `${sy.id}:${sy.assignedMembershipId}:${sy.version}`,
        ].sort(),
      );
      // Another manager on the APPROVED trade: transition table.
      const other = await approve(mia, t.id, 3);
      expect(other.status).toBe(409);
      expect(other.body.error.code).toBe('INVALID_TRANSITION');
    });

    it('an overnight incoming shift on the DST day -> approved and swapped', async () => {
      // Berlin springs forward on 2027-03-28 at 02:00: 22:00 -> 06:00 is 7 real hours.
      const start = DateTime.fromISO('2027-03-27T22:00', { zone: TZ });
      const y = await makeShift(ben.membershipId, {
        startAt: start.toJSDate(),
        endAt: start.plus({ hours: 7 }).toJSDate(),
      });
      const t = await pendingTrade({ y });
      const res = await approve(max, t.id);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('APPROVED');
      const sy = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: y } });
      expect(sy.assignedMembershipId).toBe(anna.membershipId);
      const sx = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } });
      expect(sx.assignedMembershipId).toBe(ben.membershipId);
    });

    it('approve while PROPOSED -> 409 INVALID_TRANSITION; reject too', async () => {
      const x = await makeShift(anna.membershipId);
      const y = await makeShift(ben.membershipId);
      const p = await api(app, anna.cookie).post(url()).send({ myShiftId: x, theirShiftId: y });
      expect(p.status).toBe(201);
      const before = await assignments([x, y]);
      for (const res of [await approve(max, p.body.id, 1), await reject(max, p.body.id, 1)]) {
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('INVALID_TRANSITION');
      }
      expect((await trade(p.body.id)).status).toBe('PROPOSED');
      expect(await assignments([x, y])).toEqual(before);
    });

    it('employees -> 403; org-B manager / unknown / malformed id -> 404; stale -> 409', async () => {
      const t = await pendingTrade();
      const before = await assignments([t.x, t.y]);
      for (const who of [anna, ben]) {
        for (const res of [await approve(who, t.id), await reject(who, t.id)]) {
          expect(res.status).toBe(403);
          expect(res.body.error.code).toBe('FORBIDDEN');
        }
      }
      expect((await approve(bManager, t.id, 2, orgBId)).status).toBe(404);
      expect((await approve(bManager, t.id)).status).toBe(404);
      expect((await approve(max, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
      expect((await approve(max, 'not-a-uuid')).status).toBe(404);
      expect((await reject(max, 'not-a-uuid')).status).toBe(404);
      const stale = await approve(max, t.id, 1);
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');
      const noBody = await api(app, max.cookie)
        .post(url(`/${t.id}/approve`))
        .send({});
      expect(noBody.status).toBe(400);
      expect((await trade(t.id)).status).toBe('PENDING_MANAGER_APPROVAL');
      expect(await assignments([t.x, t.y])).toEqual(before);
    });

    it('expired trade -> 409 TRADE_EXPIRED, trade expires, shifts unchanged', async () => {
      const t = await pendingTrade();
      const before = await assignments([t.x, t.y]);
      await ctx.prisma.tradeRequest.update({
        where: { id: t.id },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      const res = await approve(max, t.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('TRADE_EXPIRED');
      expect((await trade(t.id)).status).toBe('EXPIRED');
      expect(await assignments([t.x, t.y])).toEqual(before);
    });

    it('an OPEN offer on a shift -> 409 TRADE_CONFLICT, nothing changes', async () => {
      const t = await pendingTrade();
      const before = await assignments([t.x, t.y]);
      await ctx.prisma.offer.create({
        data: {
          organizationId: orgId,
          shiftId: t.y,
          kind: 'GIVE_AWAY',
          originalOwnerMembershipId: ben.membershipId,
          createdByMembershipId: ben.membershipId,
          expiresAt: new Date(Date.now() + 24 * 3600_000),
        },
      });
      const res = await approve(max, t.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('TRADE_CONFLICT');
      const row = await trade(t.id);
      expect(row.status).toBe('PENDING_MANAGER_APPROVAL');
      expect(row.version).toBe(2);
      expect(await assignments([t.x, t.y])).toEqual(before);
    });
  });

  describe('approve: recheck and changed shifts commit INVALIDATED', () => {
    const expectInvalidated = async (
      t: { id: string; x: string; y: string },
      reason: 'RECHECK_FAILED' | 'SHIFT_CHANGED' | 'SHIFT_DELETED',
    ) => {
      const row = await trade(t.id);
      expect(row.status).toBe('INVALIDATED');
      expect(row.resolutionReason).toBe(reason);
      expect(row.resolvedAt).not.toBeNull();
      expect(row.version).toBe(3);
      expect(await auditActions(t.id)).toEqual([
        'trade.proposed',
        'trade.accepted',
        'trade.invalidated',
      ]);
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { entityId: t.id, action: 'trade.invalidated' },
      });
      expect(audit.metadata).toMatchObject({ reason });
      for (const [who, role] of [
        [anna, 'initiator'],
        [ben, 'counterparty'],
        [mia, 'manager'],
      ] as const) {
        const notes = await notificationsFor(who.membershipId, 'TRADE_INVALIDATED', t.id);
        expect(notes).toHaveLength(1);
        expect(notes[0].payload).toMatchObject({ role, tradeReason: reason });
      }
      // The approving manager is the actor and is not notified.
      expect(await notificationsFor(max.membershipId, 'TRADE_INVALIDATED', t.id)).toHaveLength(0);
      expect(await notificationsFor(anna.membershipId, 'TRADE_APPROVED', t.id)).toHaveLength(0);
      // No offer is ever created for a failed trade.
      expect(await ctx.prisma.offer.count({ where: { shiftId: { in: [t.x, t.y] } } })).toBe(0);
    };

    it('Ben unavailable over X after accepting -> 422, INVALIDATED (RECHECK_FAILED)', async () => {
      const t = await pendingTrade();
      const sx = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } });
      await ctx.prisma.unavailability.create({
        data: {
          organizationId: orgId,
          membershipId: ben.membershipId,
          startAt: sx.startAt,
          endAt: sx.endAt,
        },
      });
      const before = await assignments([t.x, t.y]);
      const res = await approve(max, t.id);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('TRADE_INELIGIBLE');
      expect(res.body.error.details).toEqual({ initiator: [], counterparty: ['UNAVAILABLE'] });
      expect(await assignments([t.x, t.y])).toEqual(before);
      await expectInvalidated(t, 'RECHECK_FAILED');
      // Approving again follows the transition table.
      const again = await approve(max, t.id, 3);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('INVALID_TRANSITION');
    });

    it('Ben’s weekly limit lowered after accepting -> 422, INVALIDATED (RECHECK_FAILED)', async () => {
      const t = await pendingTrade();
      await ctx.prisma.membership.update({
        where: { id: ben.membershipId },
        data: { weeklyLimitMin: 60 },
      });
      try {
        const before = await assignments([t.x, t.y]);
        const res = await approve(max, t.id);
        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('TRADE_INELIGIBLE');
        expect(res.body.error.details.counterparty).toContain('WEEKLY_LIMIT');
        expect(await assignments([t.x, t.y])).toEqual(before);
        await expectInvalidated(t, 'RECHECK_FAILED');
      } finally {
        await ctx.prisma.membership.update({
          where: { id: ben.membershipId },
          data: { weeklyLimitMin: null },
        });
      }
    });

    it('X edited between accept and approve -> 409 TRADE_CONFLICT, INVALIDATED (SHIFT_CHANGED)', async () => {
      const t = await pendingTrade();
      const sx = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } });
      await ctx.prisma.shift.update({
        where: { id: t.x },
        data: {
          startAt: new Date(sx.startAt.getTime() + 30 * 60_000),
          version: { increment: 1 },
        },
      });
      const before = await assignments([t.x, t.y]);
      const res = await approve(max, t.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('TRADE_CONFLICT');
      expect(await assignments([t.x, t.y])).toEqual(before);
      await expectInvalidated(t, 'SHIFT_CHANGED');
    });

    it('Y soft-deleted between accept and approve -> 409 TRADE_CONFLICT, INVALIDATED (SHIFT_DELETED)', async () => {
      const t = await pendingTrade();
      const sx0 = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } });
      await ctx.prisma.shift.update({ where: { id: t.y }, data: { deletedAt: new Date() } });
      const res = await approve(max, t.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('TRADE_CONFLICT');
      await expectInvalidated(t, 'SHIFT_DELETED');
      // The other shift is untouched: same assignee, same version.
      const sx = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } });
      expect(sx.assignedMembershipId).toBe(anna.membershipId);
      expect(sx.version).toBe(sx0.version);
    });

    it('Y reassigned without a version bump -> 409 TRADE_CONFLICT, INVALIDATED', async () => {
      const t = await pendingTrade();
      const dora = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Dora',
        skillNames: ['BAR'],
      });
      await ctx.prisma.shift.update({
        where: { id: t.y },
        data: { assignedMembershipId: dora.membershipId },
      });
      const res = await approve(max, t.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('TRADE_CONFLICT');
      const sy = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.y } });
      expect(sy.assignedMembershipId).toBe(dora.membershipId);
      expect((await trade(t.id)).resolutionReason).toBe('SHIFT_CHANGED');
    });
  });

  it('an overnight incoming shift that breaks rest -> 422 at propose', async () => {
    // Ben's Y runs 22:00 -> 06:00; Anna already works 12:00 the same morning (6 h rest).
    const night = DateTime.fromJSDate(nextSlot().startAt).setZone(TZ).set({ hour: 22 });
    nextSlot();
    const y = await makeShift(ben.membershipId, {
      startAt: night.toJSDate(),
      endAt: night.plus({ hours: 8 }).toJSDate(),
    });
    const noon = night.plus({ hours: 14 });
    await makeShift(anna.membershipId, {
      startAt: noon.toJSDate(),
      endAt: noon.plus({ hours: 4 }).toJSDate(),
    });
    const x = await makeShift(anna.membershipId);
    const res = await api(app, anna.cookie).post(url()).send({ myShiftId: x, theirShiftId: y });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('TRADE_INELIGIBLE');
    expect(res.body.error.details.initiator).toContain('MIN_REST');
    expect(res.body.error.details.counterparty).toEqual([]);
  });

  describe('reject', () => {
    it('PENDING -> REJECTED, assignments unchanged, both notified; repeat -> 200', async () => {
      const t = await pendingTrade();
      const before = await assignments([t.x, t.y]);
      const res = await reject(max, t.id);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'REJECTED',
        version: 3,
        resolutionReason: 'REJECTED',
      });
      expect(res.body.resolvedAt).not.toBeNull();
      expect((await trade(t.id)).resolvedByMembershipId).toBe(max.membershipId);
      expect(await assignments([t.x, t.y])).toEqual(before);
      expect(await auditActions(t.id)).toEqual([
        'trade.proposed',
        'trade.accepted',
        'trade.rejected',
      ]);
      for (const [who, role] of [
        [anna, 'initiator'],
        [ben, 'counterparty'],
      ] as const) {
        const notes = await notificationsFor(who.membershipId, 'TRADE_REJECTED', t.id);
        expect(notes).toHaveLength(1);
        expect(notes[0].payload).toMatchObject({ role, tradeId: t.id });
      }
      expect(await notificationsFor(mia.membershipId, 'TRADE_REJECTED', t.id)).toHaveLength(0);

      const again = await reject(max, t.id);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ status: 'REJECTED', version: 3 });
      const approveAfter = await approve(max, t.id, 3);
      expect(approveAfter.status).toBe(409);
      expect(approveAfter.body.error.code).toBe('INVALID_TRANSITION');
      expect(await assignments([t.x, t.y])).toEqual(before);
    });
  });

  describe('self-approval', () => {
    it('sole manager approves own trade -> 200, selfApproved true; with a second manager -> 403', async () => {
      const soloOrg = (await makeOrg(ctx.prisma, { timezone: TZ })).orgId;
      const sam = await makeMember(ctx, soloOrg, { accessLevel: 'MANAGER', name: 'Sam' });
      const eli = await makeMember(ctx, soloOrg, { accessLevel: 'EMPLOYEE', name: 'Eli' });
      // An inactive admin does not count as a second approver.
      const gone = await makeMember(ctx, soloOrg, { accessLevel: 'ADMIN', name: 'Gone' });
      await ctx.prisma.membership.update({
        where: { id: gone.membershipId },
        data: { status: 'DEACTIVATED' },
      });
      const shift = (who: Member) => makeShift(who.membershipId, nextSlot(), [], soloOrg);

      const solo = await pendingTrade({
        from: sam,
        to: eli,
        org: soloOrg,
        x: await shift(sam),
        y: await shift(eli),
      });
      const ok = await approve(sam, solo.id, 2, soloOrg);
      expect(ok.status).toBe(200);
      expect(ok.body.status).toBe('APPROVED');
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { entityId: solo.id, action: 'trade.approved' },
      });
      expect(audit.metadata).toMatchObject({ selfApproved: true });
      // Sam is the actor: only Eli is told.
      expect(await notificationsFor(eli.membershipId, 'TRADE_APPROVED', solo.id)).toHaveLength(1);
      expect(await notificationsFor(sam.membershipId, 'TRADE_APPROVED', solo.id)).toHaveLength(0);

      const tia = await makeMember(ctx, soloOrg, { accessLevel: 'MANAGER', name: 'Tia' });
      // Sam as initiator, then Sam as counterparty: both forbidden while Tia exists.
      const asInitiator = await pendingTrade({
        from: sam,
        to: eli,
        org: soloOrg,
        x: await shift(sam),
        y: await shift(eli),
      });
      const asCounterparty = await pendingTrade({
        from: eli,
        to: sam,
        org: soloOrg,
        x: await shift(eli),
        y: await shift(sam),
      });
      for (const t of [asInitiator, asCounterparty]) {
        const before = await assignments([t.x, t.y]);
        const res = await approve(sam, t.id, 2, soloOrg);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');
        expect((await trade(t.id)).status).toBe('PENDING_MANAGER_APPROVAL');
        expect(await assignments([t.x, t.y])).toEqual(before);
      }
      const byTia = await approve(tia, asInitiator.id, 2, soloOrg);
      expect(byTia.status).toBe(200);
      const tiaAudit = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { entityId: asInitiator.id, action: 'trade.approved' },
      });
      expect(tiaAudit.metadata).toMatchObject({ selfApproved: false });
    });
  });

  describe('concurrency and rollback', () => {
    it('two managers approve at once -> one swap: exactly one 200 and one 409', async () => {
      const t = await pendingTrade();
      const [sx0, sy0] = await Promise.all(
        [t.x, t.y].map((id) => ctx.prisma.shift.findUniqueOrThrow({ where: { id } })),
      );
      const results = await Promise.all([approve(max, t.id), approve(mia, t.id)]);
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 409]);
      const loser = results.find((r) => r.status === 409)!;
      expect(loser.body.error.code).toBe('INVALID_TRANSITION');
      expect((await trade(t.id)).status).toBe('APPROVED');
      const [sx, sy] = await Promise.all(
        [t.x, t.y].map((id) => ctx.prisma.shift.findUniqueOrThrow({ where: { id } })),
      );
      expect(sx.assignedMembershipId).toBe(ben.membershipId);
      expect(sy.assignedMembershipId).toBe(anna.membershipId);
      expect(sx.version).toBe(sx0.version + 1);
      expect(sy.version).toBe(sy0.version + 1);
      expect(
        await ctx.prisma.auditLog.count({ where: { entityId: t.id, action: 'trade.approved' } }),
      ).toBe(1);
      expect(
        await ctx.prisma.auditLog.count({
          where: { entityId: { in: [t.x, t.y] }, action: 'shift.updated' },
        }),
      ).toBe(2);
    });

    it('the same manager double-clicks -> both 200, swapped once', async () => {
      const t = await pendingTrade();
      const before = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } });
      const results = await Promise.all([approve(max, t.id), approve(max, t.id)]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      const sx = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } });
      expect(sx.assignedMembershipId).toBe(ben.membershipId);
      expect(sx.version).toBe(before.version + 1);
    });

    it.each(['trade.approved', 'shift.updated'])(
      'audit %s throws -> 500, trade still PENDING, both shifts unchanged (versions too)',
      async (failOn) => {
        const t = await pendingTrade();
        const before = await assignments([t.x, t.y]);
        const original = AuditService.prototype.record;
        let seen = 0;
        jest.spyOn(AuditService.prototype, 'record').mockImplementation(function (
          this: AuditService,
          ...args: Parameters<AuditService['record']>
        ) {
          // For shift.updated, fail on the SECOND shift: the first shift's write must roll back.
          if (args[1].action === failOn && ++seen === (failOn === 'shift.updated' ? 2 : 1)) {
            throw new Error(`boom on ${failOn}`);
          }
          return original.apply(this, args);
        });
        const res = await approve(max, t.id);
        expect(res.status).toBe(500);
        jest.restoreAllMocks();

        const row = await trade(t.id);
        expect(row.status).toBe('PENDING_MANAGER_APPROVAL');
        expect(row.version).toBe(2);
        expect(row.resolvedAt).toBeNull();
        expect(await assignments([t.x, t.y])).toEqual(before);
        expect(await auditActions(t.id)).toEqual(['trade.proposed', 'trade.accepted']);
        expect(
          await ctx.prisma.auditLog.count({
            where: { entityId: { in: [t.x, t.y] }, action: 'shift.updated' },
          }),
        ).toBe(0);
        expect(await notificationsFor(anna.membershipId, 'TRADE_APPROVED', t.id)).toHaveLength(0);

        // Nothing half-done: the same request now succeeds.
        const retry = await approve(max, t.id);
        expect(retry.status).toBe(200);
        expect(retry.body.status).toBe('APPROVED');
      },
    );
  });

  describe('expiry', () => {
    const proposedTrade = async () => {
      const x = await makeShift(anna.membershipId);
      const y = await makeShift(ben.membershipId);
      const res = await api(app, anna.cookie).post(url()).send({ myShiftId: x, theirShiftId: y });
      expect(res.status).toBe(201);
      return { id: res.body.id as string, x, y };
    };
    const makeDue = (id: string) =>
      ctx.prisma.tradeRequest.update({
        where: { id },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
    const act = (who: Member, id: string, action: string, version: number) =>
      api(app, who.cookie)
        .post(url(`/${id}/${action}`))
        .send({ version });
    const expectExpiredCommitted = async (id: string, version: number) => {
      const row = await trade(id);
      expect(row).toMatchObject({
        status: 'EXPIRED',
        resolutionReason: 'EXPIRED',
        resolvedByMembershipId: null,
        version,
      });
      expect(row.resolvedAt).not.toBeNull();
      const audit = await ctx.prisma.auditLog.findMany({
        where: { entityId: id, action: 'trade.expired' },
      });
      expect(audit).toHaveLength(1);
      expect(audit[0].actorMembershipId).toBeNull();
    };

    it('accept on a due PROPOSED trade -> 409 TRADE_EXPIRED, EXPIRED committed, parties told', async () => {
      const t = await proposedTrade();
      const before = await assignments([t.x, t.y]);
      await makeDue(t.id);
      const res = await act(ben, t.id, 'accept', 1);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('TRADE_EXPIRED');
      await expectExpiredCommitted(t.id, 2);
      expect(await assignments([t.x, t.y])).toEqual(before);
      // system event: nobody is dropped as actor, managers only if it was PENDING
      for (const m of [anna, ben]) {
        expect(await notificationsFor(m.membershipId, 'TRADE_EXPIRED', t.id)).toHaveLength(1);
      }
      expect(await notificationsFor(max.membershipId, 'TRADE_EXPIRED', t.id)).toHaveLength(0);
      // repeat is still TRADE_EXPIRED, nothing written twice
      const again = await act(ben, t.id, 'accept', 1);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('TRADE_EXPIRED');
      expect((await act(anna, t.id, 'cancel', 2)).body.error.code).toBe('TRADE_EXPIRED');
      await expectExpiredCommitted(t.id, 2);
    });

    it('approve on a due PENDING trade -> 409 TRADE_EXPIRED, EXPIRED committed, managers told too', async () => {
      const t = await pendingTrade();
      const before = await assignments([t.x, t.y]);
      await makeDue(t.id);
      const res = await approve(max, t.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('TRADE_EXPIRED');
      await expectExpiredCommitted(t.id, 3);
      expect(await assignments([t.x, t.y])).toEqual(before);
      for (const m of [anna, ben, max, mia]) {
        expect(await notificationsFor(m.membershipId, 'TRADE_EXPIRED', t.id)).toHaveLength(1);
      }
      expect((await approve(max, t.id, 3)).body.error.code).toBe('TRADE_EXPIRED');
      expect((await reject(max, t.id, 3)).body.error.code).toBe('TRADE_EXPIRED');
    });

    it.each([
      ['reject', 'pending', 'max'],
      ['cancel', 'pending', 'anna'],
      ['cancel', 'proposed', 'anna'],
      ['decline', 'proposed', 'ben'],
    ] as const)(
      '%s on a due %s trade -> 409 TRADE_EXPIRED, EXPIRED committed',
      async (action, kind, name) => {
        const who = { max, anna, ben }[name];
        const t = kind === 'pending' ? await pendingTrade() : await proposedTrade();
        await makeDue(t.id);
        const res = await act(who, t.id, action, kind === 'pending' ? 2 : 1);
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('TRADE_EXPIRED');
        await expectExpiredCommitted(t.id, kind === 'pending' ? 3 : 2);
      },
    );

    it('a stale version on a due trade is still TRADE_EXPIRED', async () => {
      const t = await proposedTrade();
      await makeDue(t.id);
      const res = await act(ben, t.id, 'accept', 99);
      expect(res.body.error.code).toBe('TRADE_EXPIRED');
      await expectExpiredCommitted(t.id, 2);
    });

    it('a trade that is not due is untouched by the lazy check', async () => {
      const t = await proposedTrade();
      expect((await act(ben, t.id, 'accept', 1)).status).toBe(200);
      expect((await trade(t.id)).status).toBe('PENDING_MANAGER_APPROVAL');
    });

    it('a repeat accept on a trade that is now due expires it instead of a stale 200', async () => {
      const t = await pendingTrade();
      await makeDue(t.id);
      const res = await act(ben, t.id, 'accept', 1);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('TRADE_EXPIRED');
      await expectExpiredCommitted(t.id, 3);
    });

    it('expireDue skips a trade whose row lock is held, then expires it on the next sweep', async () => {
      const service = app.get(TradesService);
      await service.expireDue(new Date()); // drain
      const held = await proposedTrade();
      const free = await proposedTrade();
      await makeDue(held.id);
      await makeDue(free.id);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const hasLock = new Promise<void>((r) => (locked = r));
      const holder = ctx.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM "trade_requests" WHERE id = ${held.id} FOR UPDATE`;
          locked();
          await gate;
        },
        { timeout: 30_000 },
      );
      await hasLock;
      try {
        expect(await service.expireDue(new Date())).toBe(1);
        expect((await trade(held.id)).status).toBe('PROPOSED');
        expect((await trade(free.id)).status).toBe('EXPIRED');
      } finally {
        release();
        await holder;
      }
      expect(await service.expireDue(new Date())).toBe(1);
      await expectExpiredCommitted(held.id, 2);
    });

    it('expireDue flips due PROPOSED and PENDING trades, skips the rest, returns the count', async () => {
      const service = app.get(TradesService);
      await service.expireDue(new Date()); // drain trades other tests left due
      const dueProposed = await proposedTrade();
      const duePending = await pendingTrade();
      const notDue = await proposedTrade();
      const declined = await proposedTrade();
      expect((await act(ben, declined.id, 'decline', 1)).status).toBe(200);
      await makeDue(dueProposed.id);
      await makeDue(duePending.id);
      await makeDue(declined.id);
      const beforeShifts = await assignments([dueProposed.x, dueProposed.y, duePending.x]);

      const count = await service.expireDue(new Date());
      expect(count).toBe(2);
      await expectExpiredCommitted(dueProposed.id, 2);
      await expectExpiredCommitted(duePending.id, 3);
      expect((await trade(notDue.id)).status).toBe('PROPOSED');
      expect((await trade(declined.id)).status).toBe('DECLINED');
      expect(await assignments([dueProposed.x, dueProposed.y, duePending.x])).toEqual(beforeShifts);
      expect(await notificationsFor(max.membershipId, 'TRADE_EXPIRED', duePending.id)).toHaveLength(
        1,
      );
      expect(
        await notificationsFor(max.membershipId, 'TRADE_EXPIRED', dueProposed.id),
      ).toHaveLength(0);
      expect(await ctx.prisma.offer.count({ where: { shiftId: { in: [dueProposed.x] } } })).toBe(0);
      expect(await service.expireDue(new Date())).toBe(0);
    });

    it('expireDue: one failing trade rolls back alone, the others still expire', async () => {
      const service = app.get(TradesService);
      await service.expireDue(new Date()); // drain trades other tests left due
      const first = await proposedTrade();
      const bad = await proposedTrade();
      const last = await pendingTrade();
      for (const t of [first, bad, last]) await makeDue(t.id);

      const original = AuditService.prototype.record;
      jest.spyOn(AuditService.prototype, 'record').mockImplementation(function (
        this: AuditService,
        ...args: Parameters<AuditService['record']>
      ) {
        if (args[1].action === 'trade.expired' && args[1].entityId === bad.id) {
          throw new Error('boom on one trade');
        }
        return original.apply(this, args);
      });
      try {
        expect(await service.expireDue(new Date())).toBe(2);
      } finally {
        jest.restoreAllMocks();
      }
      await expectExpiredCommitted(first.id, 2);
      await expectExpiredCommitted(last.id, 3);
      const row = await trade(bad.id);
      expect(row.status).toBe('PROPOSED');
      expect(row.version).toBe(1);
      expect(await notificationsFor(anna.membershipId, 'TRADE_EXPIRED', bad.id)).toHaveLength(0);

      // The next sweep picks the failed trade up again.
      expect(await service.expireDue(new Date())).toBe(1);
      await expectExpiredCommitted(bad.id, 2);
    });
  });
});
