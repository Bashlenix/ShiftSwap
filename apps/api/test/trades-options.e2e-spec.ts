import type { INestApplication } from '@nestjs/common';
import type { TradeOptionDto, TradeReviewDto } from '@shiftswap/shared';
import { DateTime } from 'luxon';
import { api, createTestApp, makeMember, makeOrg, type TestCtx } from './helpers/test-app';

type Member = { membershipId: string; cookie?: string };

const TZ = 'Europe/Berlin';

/** Berlin-local `days` from now at `hour`:00, `hours` long. */
function slot(days: number, hours = 4, hour = 10) {
  const start = DateTime.now()
    .setZone(TZ)
    .plus({ days })
    .set({ hour, minute: 0, second: 0, millisecond: 0 });
  return { startAt: start.toJSDate(), endAt: start.plus({ hours }).toJSDate() };
}

describe('trade options and manager review', () => {
  let ctx: TestCtx;
  let app: INestApplication;
  let orgId: string;
  let orgBId: string;
  let barSkillId: string;
  let max: Member;
  let anna: Member;
  let ben: Member;
  let eva: Member;
  let carla: Member;
  let dan: Member;
  let bShiftId: string;

  const url = (p = '') => `/api/v1/orgs/${orgId}/trades${p}`;
  const options = (who: Member, shiftId: string) =>
    api(app, who.cookie).get(url(`/options?shiftId=${shiftId}`));

  const makeShift = async (
    assignee: string | null,
    when: { startAt: Date; endAt: Date },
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

  const ids = (body: TradeOptionDto[]) => body.map((o) => o.shift.id);

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    orgId = (await makeOrg(ctx.prisma, { timezone: TZ, offerLeadTimeMin: 120 })).orgId;
    max = await makeMember(ctx, orgId, { accessLevel: 'MANAGER', name: 'Max' });
    const emp = (name: string, skillNames: string[] = ['BAR']) =>
      makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', name, skillNames });
    anna = await emp('Anna');
    ben = await emp('Ben');
    eva = await emp('Eva');
    carla = await emp('Carla', []);
    dan = await emp('Dan');
    barSkillId = (
      await ctx.prisma.skill.findFirstOrThrow({ where: { organizationId: orgId, name: 'BAR' } })
    ).id;
    orgBId = (await makeOrg(ctx.prisma, { timezone: TZ })).orgId;
    const bEmp = await makeMember(ctx, orgBId, { accessLevel: 'EMPLOYEE', name: 'B Emp' });
    bShiftId = await makeShift(bEmp.membershipId, slot(4), [], orgBId);
  });
  afterAll(async () => {
    await app?.close();
  });

  describe('GET /trades/options', () => {
    let mine: string;
    let benSame: string;
    let evaLonger: string;
    const excluded: Record<string, string> = {};
    // Shifts a test adds on top of the fixtures; retired afterwards so they cannot crowd the
    // 8-option limit of later tests.
    const scratch: string[] = [];
    const scratchShift = async (...args: Parameters<typeof makeShift>) => {
      const id = await makeShift(...args);
      scratch.push(id);
      return id;
    };
    afterEach(async () => {
      await ctx.prisma.shift.updateMany({
        where: { id: { in: scratch.splice(0) } },
        data: { deletedAt: new Date() },
      });
    });

    beforeAll(async () => {
      // Anna gives a 4 h shift on day 3. Ben has the same hours, Eva 2 h more.
      mine = await makeShift(anna.membershipId, slot(3));
      benSame = await makeShift(ben.membershipId, slot(5));
      // Starts EARLIER than Ben's shift, so start order and hour-difference order disagree.
      evaLonger = await makeShift(eva.membershipId, slot(4, 6));
      // Excluded shifts.
      excluded.carlaNoSkill = await makeShift(carla.membershipId, slot(9));
      excluded.openOffer = await makeShift(ben.membershipId, slot(11));
      await ctx.prisma.offer.create({
        data: {
          organizationId: orgId,
          shiftId: excluded.openOffer,
          kind: 'GIVE_AWAY',
          originalOwnerMembershipId: ben.membershipId,
          createdByMembershipId: ben.membershipId,
          expiresAt: new Date(Date.now() + 24 * 3600_000),
        },
      });
      excluded.inTrade = await makeShift(eva.membershipId, slot(9));
      const other = await makeShift(ben.membershipId, slot(13));
      await ctx.prisma.tradeRequest.create({
        data: {
          organizationId: orgId,
          initiatorMembershipId: eva.membershipId,
          counterpartyMembershipId: ben.membershipId,
          initiatorShiftId: excluded.inTrade,
          counterpartyShiftId: other,
          initiatorShiftVersion: 1,
          counterpartyShiftVersion: 1,
          expiresAt: new Date(Date.now() + 24 * 3600_000),
        },
      });
      excluded.inTradeOther = other;
      excluded.deactivated = await makeShift(dan.membershipId, slot(6));
      await ctx.prisma.membership.update({
        where: { id: dan.membershipId },
        data: { status: 'DEACTIVATED' },
      });
      excluded.unassigned = await makeShift(null, slot(8));
      excluded.deleted = await makeShift(ben.membershipId, slot(10));
      await ctx.prisma.shift.update({
        where: { id: excluded.deleted },
        data: { deletedAt: new Date() },
      });
      excluded.beyond14 = await makeShift(ben.membershipId, slot(16));
      excluded.annaOther = await makeShift(anna.membershipId, slot(12));
      excluded.tooSoon = await makeShift(ben.membershipId, {
        startAt: new Date(Date.now() + 60 * 60_000),
        endAt: new Date(Date.now() + 5 * 60 * 60_000),
      });
      // Org B shift at a compatible time must never show up.
      await ctx.prisma.shift.update({
        where: { id: bShiftId },
        data: slot(5),
      });
    });

    it('returns eligible colleague shifts ranked by mutual score', async () => {
      // Isolated pair: Bea gives a slot; Paul PREFERS it and Bea PREFERS his shift; Cara's shift is
      // closer in time (so the tie-break favours her) but she AVOIDS Bea's slot: only score puts Paul first.
      const emp = (name: string) =>
        makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', name, skillNames: ['BAR'] });
      const [bea, paul, cara] = [await emp('Bea'), await emp('Paul'), await emp('Cara')];
      // 08:00-12:00 touches only the MORNING slot; preferences are stored per shift's weekday.
      const mineS = slot(3, 4, 8);
      const paulS = slot(5, 4, 8);
      const caraS = slot(4, 4, 8);
      const weekday = (w: { startAt: Date }) =>
        DateTime.fromJSDate(w.startAt).setZone(TZ).weekday - 1;
      const pref = (m: Member, w: { startAt: Date }, value: 'PREFERRED' | 'AVOID') =>
        ctx.prisma.preference.create({
          data: {
            organizationId: orgId,
            membershipId: m.membershipId,
            weekday: weekday(w),
            slot: 'MORNING',
            value,
          },
        });
      const beaShift = await scratchShift(bea.membershipId, mineS);
      const paulShift = await scratchShift(paul.membershipId, paulS);
      const caraShift = await scratchShift(cara.membershipId, caraS);
      await pref(bea, paulS, 'PREFERRED');
      await pref(paul, mineS, 'PREFERRED');
      await pref(cara, mineS, 'AVOID');

      const res = await options(bea, beaShift);
      expect(res.status).toBe(200);
      const body = res.body as TradeOptionDto[];
      const ours = body.filter((o) => [paulShift, caraShift].includes(o.shift.id));
      expect(ids(ours)).toEqual([paulShift, caraShift]);
      expect(ours[0]).toMatchObject({
        ownerMembershipId: paul.membershipId,
        ownerName: 'Paul',
        matchType: 'POTENTIAL',
        durationDeltaMin: 0,
      });
      expect(ours[0].reasons).toEqual(
        expect.arrayContaining(['PREFERRED_TIME', 'SAME_DURATION', 'SCHEDULES_COMPATIBLE']),
      );
      expect(ours[1].reasons).not.toContain('PREFERRED_TIME');
      // Ben (neutral, same hours) and Eva (+2 h) from the shared fixtures are present, too.
      expect(ids(body)).toEqual(expect.arrayContaining([benSame, evaLonger]));
      expect(body.find((o) => o.shift.id === evaLonger)?.durationDeltaMin).toBe(120);
      expect(body.find((o) => o.shift.id === benSame)?.shift.requiredSkillIds).toEqual([
        barSkillId,
      ]);
    });

    it('labels an opted-in shift MUTUAL_INTEREST with COWORKER_INTERESTED, others POTENTIAL', async () => {
      const opted = await scratchShift(eva.membershipId, slot(7, 4, 10));
      await ctx.prisma.shift.update({
        where: { id: opted },
        data: { exchangeOpenByMembershipId: eva.membershipId },
      });
      const body = (await options(anna, mine)).body as TradeOptionDto[];
      const hit = body.find((o) => o.shift.id === opted)!;
      expect(hit.matchType).toBe('MUTUAL_INTEREST');
      expect(hit.reasons).toContain('COWORKER_INTERESTED');
      const plain = body.find((o) => o.shift.id === benSame)!;
      expect(plain.matchType).toBe('POTENTIAL');
      expect(plain.reasons).not.toContain('COWORKER_INTERESTED');
      expect(body.filter((o) => o.matchType === 'MUTUAL_INTEREST').map((o) => o.shift.id)).toEqual([
        opted,
      ]);
    });

    it('opt-in by a previous owner does not count after reassignment', async () => {
      const moved = await scratchShift(eva.membershipId, slot(8, 4, 10));
      await ctx.prisma.shift.update({
        where: { id: moved },
        data: { exchangeOpenByMembershipId: eva.membershipId },
      });
      // Reassigned without clearing the marker: it still names Eva, but Ben owns the shift now.
      await ctx.prisma.shift.update({
        where: { id: moved },
        data: { assignedMembershipId: ben.membershipId },
      });
      const hit = ((await options(anna, mine)).body as TradeOptionDto[]).find(
        (o) => o.shift.id === moved,
      )!;
      expect(hit.ownerMembershipId).toBe(ben.membershipId);
      expect(hit.matchType).toBe('POTENTIAL');
      expect(hit.reasons).not.toContain('COWORKER_INTERESTED');
    });

    it('two identical requests return the same order', async () => {
      const first = await options(anna, mine);
      const second = await options(anna, mine);
      expect(ids(second.body)).toEqual(ids(first.body));
      expect(ids(first.body).length).toBeGreaterThan(1);
    });

    it('excludes ineligible, offered, in-trade, deactivated, unassigned, deleted, out-of-window and org-B shifts', async () => {
      const got = ids((await options(anna, mine)).body);
      for (const id of [...Object.values(excluded), bShiftId]) expect(got).not.toContain(id);
    });

    it('leaks nothing beyond the TradeOptionDto keys', async () => {
      // Ben stores a preference, an unavailability and a weekly limit; none of it may appear.
      await ctx.prisma.preference.create({
        data: {
          organizationId: orgId,
          membershipId: ben.membershipId,
          weekday: 0,
          slot: 'MORNING',
          value: 'AVOID',
        },
      });
      await ctx.prisma.unavailability.create({
        data: { organizationId: orgId, membershipId: ben.membershipId, ...slot(20) },
      });
      await ctx.prisma.shift.update({
        where: { id: benSame },
        data: { notes: 'secret-note' },
      });
      const res = await options(anna, mine);
      expect(res.status).toBe(200);
      const body = res.body as Record<string, unknown>[];
      expect(body.length).toBeGreaterThan(0);
      for (const option of body) {
        expect(Object.keys(option).sort()).toEqual([
          'durationDeltaMin',
          'matchType',
          'ownerMembershipId',
          'ownerName',
          'reasons',
          'shift',
        ]);
        expect(Object.keys(option.shift as object).sort()).toEqual([
          'endAt',
          'id',
          'location',
          'requiredSkillIds',
          'startAt',
        ]);
      }
      expect(JSON.stringify(res.body)).not.toMatch(
        /score|breakdown|preference|unavailab|failedRules|notes|secret-note|exchangeOpen/i,
      );
    });

    it('shows no option when the caller is unavailable over the colleague shift', async () => {
      const a = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Una',
        skillNames: ['BAR'],
      });
      const aMine = await scratchShift(a.membershipId, slot(2, 4, 6));
      const target = await scratchShift(ben.membershipId, slot(13, 4, 22));
      expect(ids((await options(a, aMine)).body)).toContain(target);
      const s = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: target } });
      await ctx.prisma.unavailability.create({
        data: {
          organizationId: orgId,
          membershipId: a.membershipId,
          startAt: s.startAt,
          endAt: s.endAt,
        },
      });
      expect(ids((await options(a, aMine)).body)).not.toContain(target);
    });

    it('returns at most 8', async () => {
      const m = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Many',
        skillNames: ['BAR'],
      });
      const mineMany = await scratchShift(m.membershipId, slot(2, 4, 8));
      const created: string[] = [];
      for (let d = 3; d <= 14; d += 1) {
        // Skip days that other fixtures use only for Many's own schedule; owners are other people.
        created.push(
          await scratchShift(
            (await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', skillNames: ['BAR'] }))
              .membershipId,
            slot(d, 4, 16),
          ),
        );
      }
      const res = await options(m, mineMany);
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(8);
    });

    it('uses a window wide enough for the caller’s other weeks (weekly limit)', async () => {
      // Week A: Sunday shift. Week B: Monday candidate; the caller already has 8 h on Wednesday
      // of week B, and a 10 h weekly limit, so taking the candidate (12 h) breaks WEEKLY_LIMIT.
      let sunday = DateTime.now().setZone(TZ).plus({ days: 2 }).set({ hour: 10, minute: 0 });
      sunday = sunday.plus({ days: 7 - sunday.weekday }).set({ second: 0, millisecond: 0 });
      const at = (d: DateTime, h: number, hours: number) => ({
        startAt: d.set({ hour: h }).toJSDate(),
        endAt: d.set({ hour: h }).plus({ hours }).toJSDate(),
      });
      const w = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Wanda',
        skillNames: ['BAR'],
      });
      await ctx.prisma.membership.update({
        where: { id: w.membershipId },
        data: { weeklyLimitMin: 600 },
      });
      const owner = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Olaf',
        skillNames: ['BAR'],
      });
      const wMine = await scratchShift(w.membershipId, at(sunday, 10, 4));
      const target = await scratchShift(owner.membershipId, at(sunday.plus({ days: 1 }), 10, 4));
      expect(ids((await options(w, wMine)).body)).toContain(target);
      await scratchShift(w.membershipId, at(sunday.plus({ days: 3 }), 8, 8));
      expect(ids((await options(w, wMine)).body)).not.toContain(target);
    });

    it('excludes an option when the OWNER is unavailable during the caller’s shift', async () => {
      const c = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Cora',
        skillNames: ['BAR'],
      });
      const owner = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Otto',
        skillNames: ['BAR'],
      });
      const cMine = await scratchShift(c.membershipId, slot(3, 4, 18));
      const target = await scratchShift(owner.membershipId, slot(5, 4, 18));
      expect(ids((await options(c, cMine)).body)).toContain(target);
      const m = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: cMine } });
      await ctx.prisma.unavailability.create({
        data: {
          organizationId: orgId,
          membershipId: owner.membershipId,
          startAt: m.startAt,
          endAt: m.endAt,
        },
      });
      expect(ids((await options(c, cMine)).body)).not.toContain(target);
    });

    it('errors: foreign/malformed/deleted -> 404, someone else’s -> 403, offered or in a trade -> 409, too soon -> 409, missing -> 400', async () => {
      expect((await options(anna, bShiftId)).status).toBe(404);
      expect((await options(anna, 'not-a-uuid')).status).toBe(404);
      expect((await options(anna, excluded.deleted)).status).toBe(404);
      expect((await options(anna, benSame)).status).toBe(403);
      const offered = await options(ben, excluded.openOffer);
      expect(offered.status).toBe(409);
      expect(offered.body.error.code).toBe('TRADE_CONFLICT');
      const inTrade = await options(eva, excluded.inTrade);
      expect(inTrade.status).toBe(409);
      expect(inTrade.body.error.code).toBe('TRADE_CONFLICT');
      const soon = await options(ben, excluded.tooSoon);
      expect(soon.status).toBe(409);
      expect(soon.body.error.code).toBe('TRADE_EXPIRED');
      expect((await api(app, anna.cookie).get(url('/options'))).status).toBe(400);
    });

    it('org-B member gets 404 for an org-A shift on own org', async () => {
      const bMember = await makeMember(ctx, orgBId, { accessLevel: 'EMPLOYEE' });
      const res = await api(app, bMember.cookie).get(
        `/api/v1/orgs/${orgBId}/trades/options?shiftId=${mine}`,
      );
      expect(res.status).toBe(404);
    });
  });

  describe('GET /trades?scope=review', () => {
    it('marks a trade ready:false with the failed rules after Ben adds unavailability; read-only', async () => {
      const x = await makeShift(anna.membershipId, slot(4, 4, 12));
      const y = await makeShift(ben.membershipId, slot(6, 4, 12));
      const proposed = await api(app, anna.cookie)
        .post(url())
        .send({ myShiftId: x, theirShiftId: y });
      expect(proposed.status).toBe(201);
      const tradeId = proposed.body.id as string;

      const first = await api(app, max.cookie).get(url('?scope=review'));
      expect(first.status).toBe(200);
      const t1 = (first.body as TradeReviewDto[]).find((t) => t.id === tradeId)!;
      expect(t1.recheck).toEqual({
        initiator: { eligible: true, failedRules: [] },
        counterparty: { eligible: true, failedRules: [] },
        ready: true,
      });

      const sx = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: x } });
      await ctx.prisma.unavailability.create({
        data: {
          organizationId: orgId,
          membershipId: ben.membershipId,
          startAt: sx.startAt,
          endAt: sx.endAt,
        },
      });
      const before = await ctx.prisma.tradeRequest.findUniqueOrThrow({ where: { id: tradeId } });
      const second = await api(app, max.cookie).get(url('?scope=review'));
      const t2 = (second.body as TradeReviewDto[]).find((t) => t.id === tradeId)!;
      expect(t2.recheck.ready).toBe(false);
      expect(t2.recheck.counterparty).toEqual({ eligible: false, failedRules: ['UNAVAILABLE'] });
      expect(t2.recheck.initiator.eligible).toBe(true);
      expect(t2.status).toBe('PROPOSED');

      // Read-only: same row, same version, no audit or notification written by the read.
      const after = await ctx.prisma.tradeRequest.findUniqueOrThrow({ where: { id: tradeId } });
      expect(after).toEqual(before);
      expect(
        await ctx.prisma.auditLog.count({ where: { entityType: 'trade', entityId: tradeId } }),
      ).toBe(1);
    });

    it('initiator-side failure on a PENDING trade -> ready:false with the initiator’s codes', async () => {
      const p = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Pia',
        skillNames: ['BAR'],
      });
      const q = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Quinn',
        skillNames: ['BAR'],
      });
      const x = await makeShift(p.membershipId, slot(8, 4, 15));
      const y = await makeShift(q.membershipId, slot(9, 4, 15));
      const proposed = await api(app, p.cookie).post(url()).send({ myShiftId: x, theirShiftId: y });
      expect(proposed.status).toBe(201);
      const accepted = await api(app, q.cookie)
        .post(url(`/${proposed.body.id}/accept`))
        .send({ version: 1 });
      expect(accepted.body.status).toBe('PENDING_MANAGER_APPROVAL');
      const sy = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: y } });
      await ctx.prisma.unavailability.create({
        data: {
          organizationId: orgId,
          membershipId: p.membershipId,
          startAt: sy.startAt,
          endAt: sy.endAt,
        },
      });
      const res = await api(app, max.cookie).get(url('?scope=review'));
      const t = (res.body as TradeReviewDto[]).find((r) => r.id === proposed.body.id)!;
      expect(t.status).toBe('PENDING_MANAGER_APPROVAL');
      expect(t.recheck).toEqual({
        initiator: { eligible: false, failedRules: ['UNAVAILABLE'] },
        counterparty: { eligible: true, failedRules: [] },
        ready: false,
      });
    });

    it('employee gets 403', async () => {
      expect((await api(app, anna.cookie).get(url('?scope=review'))).status).toBe(403);
    });
  });
});
