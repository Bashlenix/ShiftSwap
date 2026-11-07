import type { INestApplication } from '@nestjs/common';
import type { NotificationType } from '@shiftswap/shared';
import { DateTime } from 'luxon';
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

describe('trades lifecycle: shift edits, deletes, offers, CSV import, deactivation', () => {
  let ctx: TestCtx;
  let app: INestApplication;
  let orgId: string;
  let barSkillId: string;
  let kitchenSkillId: string;
  let anna: Member;
  let ben: Member;
  let cara: Member;
  let max: Member;
  let mia: Member;
  let n = 0;
  const ip = () => `10.7.${Math.floor(n / 250)}.${n++ % 250}`;

  const url = (p = '') => `/api/v1/orgs/${orgId}/trades${p}`;
  const shiftsUrl = (p = '') => `/api/v1/orgs/${orgId}/shifts${p}`;
  const offersUrl = (p = '') => `/api/v1/orgs/${orgId}/offers${p}`;

  const makeShift = async (assignee: string | null, when = nextSlot()) =>
    (
      await ctx.prisma.shift.create({
        data: {
          organizationId: orgId,
          assignedMembershipId: assignee,
          ...when,
          location: 'Main',
          skills: { create: [{ skillId: barSkillId }] },
        },
      })
    ).id;

  /** Anna's X for Ben's Y; `accepted` makes it PENDING_MANAGER_APPROVAL (version 2). */
  const makeTrade = async (accepted: boolean, a: Member = anna, b: Member = ben) => {
    const x = await makeShift(a.membershipId);
    const y = await makeShift(b.membershipId);
    const proposed = await api(app, a.cookie).post(url()).send({ myShiftId: x, theirShiftId: y });
    expect(proposed.status).toBe(201);
    if (accepted) {
      const res = await api(app, b.cookie)
        .post(url(`/${proposed.body.id}/accept`))
        .send({ version: 1 });
      expect(res.status).toBe(200);
    }
    return { id: proposed.body.id as string, x, y, a, b };
  };

  const trade = (id: string) => ctx.prisma.tradeRequest.findUniqueOrThrow({ where: { id } });
  const shiftVersion = async (id: string) =>
    (await ctx.prisma.shift.findUniqueOrThrow({ where: { id } })).version;
  const patchShift = async (who: Member, id: string, body: Record<string, unknown>) =>
    api(app, who.cookie)
      .patch(shiftsUrl(`/${id}`))
      .send({ version: await shiftVersion(id), ...body });
  const notificationsFor = async (membershipId: string, type: NotificationType, tradeId: string) =>
    (
      await ctx.prisma.notification.findMany({
        where: { recipientMembershipId: membershipId, type },
      })
    ).filter((x) => (x.payload as { tradeId?: string }).tradeId === tradeId);
  /** Two fresh employees for tests that deactivate someone. */
  const freshPair = async () => {
    const mk = (name: string) =>
      makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', name, skillNames: ['BAR'] });
    return [await mk('Ada'), await mk('Bo')] as const;
  };
  const deactivate = (actor: Member, target: Member) =>
    api(app, actor.cookie).post(`/api/v1/orgs/${orgId}/members/${target.membershipId}/deactivate`);
  const offersOn = (ids: string[]) =>
    ctx.prisma.offer.findMany({ where: { shiftId: { in: ids } } });

  /** INVALIDATED with `reason`, resolved by `actor`, audited, notified per matrix, no offer. */
  const expectInvalidated = async (
    t: { id: string; x: string; y: string; a: Member; b: Member },
    reason: string,
    actor: Member,
    wasPending: boolean,
  ) => {
    const row = await trade(t.id);
    expect(row.status).toBe('INVALIDATED');
    expect(row.resolutionReason).toBe(reason);
    expect(row.resolvedByMembershipId).toBe(actor.membershipId);
    expect(row.resolvedAt).not.toBeNull();
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { entityId: t.id, action: 'trade.invalidated' },
    });
    expect(audit.actorMembershipId).toBe(actor.membershipId);
    expect(audit.metadata).toMatchObject({ reason });
    expect(audit.after).toMatchObject({ status: 'INVALIDATED' });
    const expected: [Member, string | null][] = [
      [t.a, 'initiator'],
      [t.b, 'counterparty'],
      [max, wasPending ? 'manager' : null],
      [mia, wasPending ? 'manager' : null],
    ];
    for (const [who, role] of expected) {
      const notes = await notificationsFor(who.membershipId, 'TRADE_INVALIDATED', t.id);
      if (who.membershipId === actor.membershipId || role === null) {
        expect(notes).toHaveLength(0);
      } else {
        expect(notes).toHaveLength(1);
        expect(notes[0].payload).toMatchObject({ role, tradeReason: reason });
      }
    }
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    orgId = (await makeOrg(ctx.prisma, { timezone: TZ, offerLeadTimeMin: LEAD_MIN })).orgId;
    max = await makeMember(ctx, orgId, { accessLevel: 'MANAGER', name: 'Max' });
    mia = await makeMember(ctx, orgId, { accessLevel: 'ADMIN', name: 'Mia' });
    anna = await makeMember(ctx, orgId, {
      accessLevel: 'EMPLOYEE',
      name: 'Anna',
      skillNames: ['BAR', 'KITCHEN'],
    });
    ben = await makeMember(ctx, orgId, {
      accessLevel: 'EMPLOYEE',
      name: 'Ben',
      skillNames: ['BAR', 'KITCHEN'],
    });
    cara = await makeMember(ctx, orgId, {
      accessLevel: 'EMPLOYEE',
      name: 'Cara',
      skillNames: ['BAR'],
    });
    const skill = (name: string) =>
      ctx.prisma.skill.findFirstOrThrow({ where: { organizationId: orgId, name } });
    barSkillId = (await skill('BAR')).id;
    kitchenSkillId = (await skill('KITCHEN')).id;
  });
  afterAll(async () => {
    await app?.close();
  });

  describe('shift edits', () => {
    it('time change after Ben accepted -> INVALIDATED (SHIFT_CHANGED), all told, approve -> 409', async () => {
      const t = await makeTrade(true);
      const sx = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } });
      const res = await patchShift(max, t.x, {
        endAt: new Date(sx.endAt.getTime() + 3_600_000).toISOString(),
      });
      expect(res.status).toBe(200);
      await expectInvalidated(t, 'SHIFT_CHANGED', max, true);
      expect(await offersOn([t.x, t.y])).toHaveLength(0);
      // Assignments untouched.
      expect(
        (await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } })).assignedMembershipId,
      ).toBe(anna.membershipId);

      const approve = await api(app, mia.cookie)
        .post(url(`/${t.id}/approve`))
        .send({ version: 3 });
      expect(approve.status).toBe(409);
      expect(approve.body.error.code).toBe('INVALID_TRANSITION');
      expect((await trade(t.id)).status).toBe('INVALIDATED');
      expect(await offersOn([t.x, t.y])).toHaveLength(0);
    });

    it('PENDING trade, X edited, then approve with the old version -> 409, no swap', async () => {
      const t = await makeTrade(true);
      const sx = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } });
      expect(
        (
          await patchShift(max, t.x, {
            startAt: new Date(sx.startAt.getTime() - 3_600_000).toISOString(),
          })
        ).status,
      ).toBe(200);
      const approve = await api(app, mia.cookie)
        .post(url(`/${t.id}/approve`))
        .send({ version: 2 });
      expect(approve.status).toBe(409);
      const [x, y] = await Promise.all(
        [t.x, t.y].map((id) => ctx.prisma.shift.findUniqueOrThrow({ where: { id } })),
      );
      expect(x.assignedMembershipId).toBe(anna.membershipId);
      expect(y.assignedMembershipId).toBe(ben.membershipId);
      expect(await notificationsFor(anna.membershipId, 'TRADE_APPROVED', t.id)).toHaveLength(0);
    });

    it('assignee change on a PROPOSED trade -> INVALIDATED, managers not told', async () => {
      const t = await makeTrade(false);
      const res = await patchShift(max, t.y, { assignedMembershipId: cara.membershipId });
      expect(res.status).toBe(200);
      await expectInvalidated(t, 'SHIFT_CHANGED', max, false);
      expect(await offersOn([t.x, t.y])).toHaveLength(0);
      // The counterparty can no longer accept.
      const accept = await api(app, ben.cookie)
        .post(url(`/${t.id}/accept`))
        .send({ version: 1 });
      expect(accept.status).toBe(409);
    });

    it('required-skill change -> INVALIDATED', async () => {
      const t = await makeTrade(true);
      const res = await patchShift(mia, t.y, { requiredSkillIds: [barSkillId, kitchenSkillId] });
      expect(res.status).toBe(200);
      await expectInvalidated(t, 'SHIFT_CHANGED', mia, true);
    });

    it('location-only and notes edits keep the trade; approve still swaps', async () => {
      const t = await makeTrade(true);
      expect((await patchShift(max, t.x, { location: 'Terrace' })).status).toBe(200);
      expect((await patchShift(max, t.y, { notes: 'Bring apron' })).status).toBe(200);
      // Same skills in another order is not a skill change.
      expect((await patchShift(max, t.x, { requiredSkillIds: [barSkillId] })).status).toBe(200);
      const row = await trade(t.id);
      expect(row).toMatchObject({ status: 'PENDING_MANAGER_APPROVAL', version: 2 });
      expect(row.initiatorShiftVersion).toBe(await shiftVersion(t.x));
      expect(row.counterpartyShiftVersion).toBe(await shiftVersion(t.y));
      expect(
        await ctx.prisma.auditLog.count({ where: { entityId: t.id, action: 'trade.invalidated' } }),
      ).toBe(0);

      const approve = await api(app, mia.cookie)
        .post(url(`/${t.id}/approve`))
        .send({ version: 2 });
      expect(approve.status).toBe(200);
      expect(approve.body.status).toBe('APPROVED');
      expect(
        (await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } })).assignedMembershipId,
      ).toBe(ben.membershipId);
    });

    it('editing a shift whose trade is terminal does nothing to the trade', async () => {
      const t = await makeTrade(false);
      const declined = await api(app, ben.cookie)
        .post(url(`/${t.id}/decline`))
        .send({ version: 1 });
      expect(declined.status).toBe(200);
      const sx = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } });
      expect(
        (
          await patchShift(max, t.x, {
            endAt: new Date(sx.endAt.getTime() + 3_600_000).toISOString(),
          })
        ).status,
      ).toBe(200);
      expect(await trade(t.id)).toMatchObject({ status: 'DECLINED', resolutionReason: 'DECLINED' });
    });
  });

  describe('shift delete', () => {
    it('deleting Y -> INVALIDATED (SHIFT_DELETED), no offer', async () => {
      const t = await makeTrade(true);
      const res = await api(app, max.cookie).delete(
        shiftsUrl(`/${t.y}?version=${await shiftVersion(t.y)}`),
      );
      expect(res.status).toBe(204);
      await expectInvalidated(t, 'SHIFT_DELETED', max, true);
      expect(await offersOn([t.x, t.y])).toHaveLength(0);
    });
  });

  describe('CSV import', () => {
    const HEADER = 'external_id,date,start,end,required_skills,assignee_external_id,location,notes';
    const importCsv = (body: string) =>
      api(app, max.cookie)
        .post(`/api/v1/orgs/${orgId}/imports/shifts?dryRun=false`)
        .set('Content-Type', 'text/csv')
        .set('X-Forwarded-For', ip())
        .send(body);

    /** Gives X an external id and Anna one, returns the CSV row for X with the given times. */
    const csvRowFor = async (
      shiftId: string,
      hours: { start: string; end: string },
      location = 'Main',
    ) => {
      const ext = `X-${shiftId}`;
      await ctx.prisma.shift.update({ where: { id: shiftId }, data: { externalId: ext } });
      await ctx.prisma.membership.update({
        where: { id: anna.membershipId },
        data: { externalId: 'ANNA-1' },
      });
      const s = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: shiftId } });
      const date = DateTime.fromJSDate(s.startAt).setZone(TZ).toISODate();
      return `${HEADER}\n${ext},${date},${hours.start},${hours.end},BAR,ANNA-1,${location},\n`;
    };

    it('changing X time through the import invalidates the trade', async () => {
      const t = await makeTrade(true);
      const res = await importCsv(await csvRowFor(t.x, { start: '10:00', end: '15:00' }));
      expect(res.status).toBe(200);
      expect(res.body.counts).toMatchObject({ update: 1 });
      await expectInvalidated(t, 'SHIFT_CHANGED', max, true);
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { entityId: t.id, action: 'trade.invalidated' },
      });
      expect(audit.metadata).toMatchObject({ reason: 'SHIFT_CHANGED', source: 'CSV' });
      expect(await offersOn([t.x, t.y])).toHaveLength(0);
    });

    it('a location-only import keeps the trade', async () => {
      const t = await makeTrade(true);
      const res = await importCsv(await csvRowFor(t.x, { start: '10:00', end: '14:00' }, 'Garden'));
      expect(res.status).toBe(200);
      expect(res.body.counts).toMatchObject({ update: 1 });
      const row = await trade(t.id);
      expect(row.status).toBe('PENDING_MANAGER_APPROVAL');
      expect(row.initiatorShiftVersion).toBe(await shiftVersion(t.x));
    });
  });

  describe('offers', () => {
    it('offering X or Y while a trade is active -> 409 TRADE_CONFLICT; after it ends -> 201', async () => {
      const t = await makeTrade(false);
      for (const [who, shiftId] of [
        [anna, t.x],
        [ben, t.y],
      ] as const) {
        const res = await api(app, who.cookie)
          .post(offersUrl())
          .send({ shiftId, kind: 'GIVE_AWAY' });
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('TRADE_CONFLICT');
      }
      expect(await offersOn([t.x, t.y])).toHaveLength(0);

      // Still refused once PENDING.
      expect(
        (
          await api(app, ben.cookie)
            .post(url(`/${t.id}/accept`))
            .send({ version: 1 })
        ).status,
      ).toBe(200);
      const pending = await api(app, anna.cookie)
        .post(offersUrl())
        .send({ shiftId: t.x, kind: 'GIVE_AWAY' });
      expect(pending.status).toBe(409);
      expect(pending.body.error.code).toBe('TRADE_CONFLICT');

      expect(
        (
          await api(app, anna.cookie)
            .post(url(`/${t.id}/cancel`))
            .send({ version: 2 })
        ).status,
      ).toBe(200);
      const after = await api(app, anna.cookie)
        .post(offersUrl())
        .send({ shiftId: t.x, kind: 'GIVE_AWAY' });
      expect(after.status).toBe(201);
    });

    it('propose and give-away racing on the same shift: never both', async () => {
      for (let i = 0; i < 3; i++) {
        const x = await makeShift(anna.membershipId);
        const y = await makeShift(ben.membershipId);
        const [p, o] = await Promise.all([
          api(app, anna.cookie).post(url()).send({ myShiftId: x, theirShiftId: y }),
          api(app, anna.cookie).post(offersUrl()).send({ shiftId: x, kind: 'GIVE_AWAY' }),
        ]);
        const statuses = [p.status, o.status].sort();
        expect(statuses).toEqual([201, 409]);
        const trades = await ctx.prisma.tradeRequest.count({ where: { initiatorShiftId: x } });
        const offers = await ctx.prisma.offer.count({ where: { shiftId: x } });
        expect(trades + offers).toBe(1);
      }
    });
  });

  describe('deactivation', () => {
    it('deactivating the counterparty -> MEMBER_DEACTIVATED; initiator keeps X, X gets no offer', async () => {
      const [a, b] = await freshPair();
      const t = await makeTrade(true, a, b);
      const res = await deactivate(max, b);
      expect(res.status).toBe(200);
      await expectInvalidated(t, 'MEMBER_DEACTIVATED', max, true);

      const x = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } });
      expect(x.assignedMembershipId).toBe(a.membershipId);
      expect(await offersOn([t.x])).toHaveLength(0);
      // Y follows the existing deactivation rule (unassigned, reposted as an open shift); the
      // trade adds nothing to it.
      const y = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.y } });
      expect(y.assignedMembershipId).toBeNull();
      expect((await offersOn([t.y])).map((o) => o.kind)).toEqual(['OPEN_SHIFT']);
    });

    it('deactivating the initiator invalidates a PROPOSED trade, managers not told', async () => {
      const [a, b] = await freshPair();
      const t = await makeTrade(false, a, b);
      const res = await deactivate(mia, a);
      expect(res.status).toBe(200);
      await expectInvalidated(t, 'MEMBER_DEACTIVATED', mia, false);
      const y = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.y } });
      expect(y.assignedMembershipId).toBe(b.membershipId);
      expect(await offersOn([t.y])).toHaveLength(0);
    });
  });

  describe('races (no deadlock, never a half-swap)', () => {
    it('approve vs. a time edit of X: exactly one wins', async () => {
      for (let i = 0; i < 3; i++) {
        const t = await makeTrade(true);
        const sx = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } });
        const [a, e] = await Promise.all([
          api(app, mia.cookie)
            .post(url(`/${t.id}/approve`))
            .send({ version: 2 }),
          api(app, max.cookie)
            .patch(shiftsUrl(`/${t.x}`))
            .send({
              version: sx.version,
              endAt: new Date(sx.endAt.getTime() + 3_600_000).toISOString(),
            }),
        ]);
        const row = await trade(t.id);
        const [x, y] = await Promise.all(
          [t.x, t.y].map((id) => ctx.prisma.shift.findUniqueOrThrow({ where: { id } })),
        );
        if (a.status === 200) {
          expect(e.status).toBe(409);
          expect(row.status).toBe('APPROVED');
          expect([x.assignedMembershipId, y.assignedMembershipId]).toEqual([
            ben.membershipId,
            anna.membershipId,
          ]);
        } else {
          expect(a.status).toBe(409);
          expect(e.status).toBe(200);
          expect(row).toMatchObject({ status: 'INVALIDATED', resolutionReason: 'SHIFT_CHANGED' });
          expect([x.assignedMembershipId, y.assignedMembershipId]).toEqual([
            anna.membershipId,
            ben.membershipId,
          ]);
        }
      }
    });

    it('approve vs. deactivating the counterparty: one wins, no half-swap', async () => {
      const [a, b] = await freshPair();
      const t = await makeTrade(true, a, b);
      const [ap, d] = await Promise.all([
        api(app, mia.cookie)
          .post(url(`/${t.id}/approve`))
          .send({ version: 2 }),
        deactivate(max, b),
      ]);
      expect(d.status).toBe(200);
      const row = await trade(t.id);
      const x = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: t.x } });
      if (ap.status === 200) {
        // Approved first; deactivation then unassigned b's new shift X.
        expect(row.status).toBe('APPROVED');
        expect(x.assignedMembershipId).toBeNull();
      } else {
        expect(ap.status).toBe(409);
        expect(row).toMatchObject({
          status: 'INVALIDATED',
          resolutionReason: 'MEMBER_DEACTIVATED',
        });
        expect(x.assignedMembershipId).toBe(a.membershipId);
        expect(await offersOn([t.x])).toHaveLength(0);
      }
    });
  });
});
