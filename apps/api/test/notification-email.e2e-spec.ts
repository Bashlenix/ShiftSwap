import { Logger, type INestApplication } from '@nestjs/common';
import {
  EMAIL_NOTIFICATION_TYPES,
  formatShiftTime,
  notificationText,
  type NotificationNames,
  type NotificationPayload,
  type NotificationType,
} from '@shiftswap/shared';
import { DateTime } from 'luxon';
import { AccountService } from '../src/account/account.service';
import { MailService } from '../src/mail/mail.service';
import { AppOriginRegistry } from '../src/notifications/app-origin';
import * as notificationMail from '../src/notifications/notification-mail';
import { NotificationMailer } from '../src/notifications/notification-mailer';
import * as notificationNames from '../src/notifications/notification-names';
import request from 'supertest';
import { createApp } from '../src/app.factory';
import { OffersService } from '../src/offers/offers.service';
import {
  api,
  createTestApp,
  TEST_ORIGIN,
  makeMember,
  makeOrg,
  type TestCtx,
} from './helpers/test-app';

type Member = { membershipId: string; userId?: string; cookie?: string };

const TZ = 'Europe/Berlin';
let dayCounter = 10;

/** Fresh 5h slot, 3 days apart from the previous one (no overlap/rest/weekly interference). */
function nextSlot() {
  dayCounter += 3;
  const start = DateTime.now()
    .setZone(TZ)
    .plus({ days: dayCounter })
    .set({ hour: 12, minute: 0, second: 0, millisecond: 0 });
  return { startAt: start.toJSDate(), endAt: start.plus({ hours: 5 }).toJSDate() };
}

describe('notification emails (outbox dispatch, SDD §23)', () => {
  let ctx: TestCtx;
  let app: INestApplication;
  let mailer: NotificationMailer;
  let mail: MailService;
  let orgId: string;
  let orgName: string;
  let owner: Member;
  let e1: Member;
  let e2: Member;
  let mgr: Member;
  let barSkillId: string;

  const url = (p = '') => `/api/v1/orgs/${orgId}/offers${p}`;
  const emailOf = async (m: Member) =>
    (await ctx.prisma.user.findUniqueOrThrow({ where: { id: m.userId! } })).email;
  /** Names looked up directly (not via resolveNames), scoped to this org. */
  const namesOf = async (payload: NotificationPayload): Promise<NotificationNames> => {
    const names: NotificationNames = {};
    for (const [key, field] of [
      ['actor', 'actorMembershipId'],
      ['owner', 'ownerMembershipId'],
      ['selected', 'selectedMembershipId'],
      ['subject', 'subjectMembershipId'],
    ] as const) {
      const id = payload[field];
      if (!id) continue;
      const m = await ctx.prisma.membership.findFirst({ where: { id, organizationId: orgId } });
      if (m) names[key] = m.displayName;
    }
    return names;
  };
  const subjectOf = async (type: NotificationType, payload: NotificationPayload) =>
    `${orgName}: ${notificationText({ type, payload, names: await namesOf(payload) }, TZ).replace(/\.$/, '')}`;
  /** Rows the claim can take: an undispatched MEMBER_DEACTIVATED row (other spec files may write
   * one directly) is never claimed, so counting it would make `drain` loop forever. */
  const pending = () =>
    ctx.prisma.notification.findMany({
      where: { emailDispatchedAt: null, type: { not: 'MEMBER_DEACTIVATED' } },
    });

  /** Empties the outbox (rows left by other spec files) and the captured mails. */
  const drain = async () => {
    // Loop on rows, not on the return value: a batch of skipped recipients returns 0.
    for (let i = 0; (await pending()).length > 0; i++) {
      if (i >= 50) throw new Error('drain: outbox still not empty after 50 dispatch batches');
      await mailer.dispatchPending(1000);
    }
    mail.sent.length = 0;
  };

  const makeShift = async (assignee: string | null) =>
    (
      await ctx.prisma.shift.create({
        data: {
          organizationId: orgId,
          assignedMembershipId: assignee,
          ...nextSlot(),
          skills: { create: [{ skillId: barSkillId }] },
        },
      })
    ).id;

  const giveAway = async (acceptors: Member[] = []) => {
    const shiftId = await makeShift(owner.membershipId);
    const res = await api(app, owner.cookie).post(url()).send({ shiftId, kind: 'GIVE_AWAY' });
    expect(res.status).toBe(201);
    const offerId = res.body.id as string;
    const acceptanceIds: string[] = [];
    for (const m of acceptors) {
      const a = await api(app, m.cookie).post(url(`/${offerId}/acceptances`));
      expect(a.status).toBe(201);
      acceptanceIds.push(a.body.id);
    }
    return { offerId, acceptanceIds };
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    mailer = app.get(NotificationMailer);
    mail = app.get(MailService);
    orgId = (await makeOrg(ctx.prisma, { timezone: TZ })).orgId;
    orgName = (await ctx.prisma.organization.findUniqueOrThrow({ where: { id: orgId } })).name;
    const mk = (accessLevel: 'EMPLOYEE' | 'MANAGER', skills: string[]) =>
      makeMember(ctx, orgId, { accessLevel, skillNames: skills });
    owner = await mk('EMPLOYEE', ['Bar']);
    e1 = await mk('EMPLOYEE', ['Bar']);
    e2 = await mk('EMPLOYEE', ['Bar']);
    mgr = await mk('MANAGER', ['Kitchen']);
    barSkillId = (
      await ctx.prisma.skill.findFirstOrThrow({ where: { organizationId: orgId, name: 'Bar' } })
    ).id;
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(drain);

  it('give-away flow: one email per committed email-type row; approval reaches all three', async () => {
    const { offerId, acceptanceIds } = await giveAway([e1, e2]);
    const res = await api(app, mgr.cookie)
      .post(url(`/${offerId}/approve`))
      .send({ acceptanceId: acceptanceIds[0], version: 1 });
    expect(res.status).toBe(200);

    const rows = await pending();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => EMAIL_NOTIFICATION_TYPES.includes(r.type))).toBe(true);

    const sent = await mailer.dispatchPending();
    expect(sent).toBe(rows.length);
    expect(mail.sent).toHaveLength(rows.length);

    const approved = rows.filter((r) => r.type === 'OFFER_APPROVED');
    expect(approved).toHaveLength(3);
    for (const m of [e1, owner, e2]) {
      const row = approved.find((r) => r.recipientMembershipId === m.membershipId)!;
      const subject = await subjectOf('OFFER_APPROVED', row.payload as NotificationPayload);
      const to = await emailOf(m);
      expect(mail.sent.filter((s) => s.to === to && s.subject === subject)).toHaveLength(1);
    }
    expect(await pending()).toEqual([]);
    expect(await mailer.dispatchPending()).toBe(0);
  });

  it('MEMBER_DEACTIVATED rows are created dispatched and never emailed', async () => {
    const admin = await makeMember(ctx, orgId, { accessLevel: 'ADMIN' });
    const target = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE' });
    const res = await api(app, admin.cookie).post(
      `/api/v1/orgs/${orgId}/members/${target.membershipId}/deactivate`,
    );
    expect(res.status).toBe(200);
    const rows = await ctx.prisma.notification.findMany({
      where: { organizationId: orgId, type: 'MEMBER_DEACTIVATED' },
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.emailDispatchedAt !== null)).toBe(true);

    await mailer.dispatchPending();
    const subject = await subjectOf('MEMBER_DEACTIVATED', {});
    expect(mail.sent.filter((s) => s.subject === subject)).toEqual([]);
  });

  it('the claim never takes a MEMBER_DEACTIVATED row, even an undispatched one', async () => {
    const target = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE' });
    const row = await ctx.prisma.notification.create({
      data: {
        organizationId: orgId,
        recipientMembershipId: target.membershipId,
        type: 'MEMBER_DEACTIVATED',
        payload: {},
      },
    });
    await mailer.dispatchPending();
    const after = await ctx.prisma.notification.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.emailDispatchedAt).toBeNull();
    await ctx.prisma.notification.delete({ where: { id: row.id } });
  });

  it('recipient deactivated or deleted before dispatch: no email, row still marked dispatched', async () => {
    const gone = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', skillNames: ['Bar'] });
    const deleted = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', skillNames: ['Bar'] });
    const { offerId } = await giveAway();
    const [goneEmail, deletedEmail] = [await emailOf(gone), await emailOf(deleted)];
    await ctx.prisma.membership.update({
      where: { id: gone.membershipId },
      data: { status: 'DEACTIVATED' },
    });
    await ctx.prisma.user.update({
      where: { id: deleted.userId! },
      data: { deletedAt: new Date() },
    });

    const rows = await pending();
    const skipped = rows.filter((r) =>
      [gone.membershipId, deleted.membershipId].includes(r.recipientMembershipId),
    );
    expect(skipped).toHaveLength(2);
    expect(skipped.every((r) => (r.payload as { offerId?: string }).offerId === offerId)).toBe(
      true,
    );

    const sent = await mailer.dispatchPending();
    expect(sent).toBe(rows.length - 2);
    expect(mail.sent.map((s) => s.to)).not.toContain(goneEmail);
    expect(mail.sent.map((s) => s.to)).not.toContain(deletedEmail);
    const after = await ctx.prisma.notification.findMany({
      where: { id: { in: skipped.map((r) => r.id) } },
    });
    expect(after.every((r) => r.emailDispatchedAt !== null)).toBe(true);

    // Reactivating does not resurrect the skipped rows.
    await ctx.prisma.membership.update({
      where: { id: gone.membershipId },
      data: { status: 'ACTIVE' },
    });
    expect(await mailer.dispatchPending()).toBe(0);
    // Keep both out of later give-aways (exact counts below).
    await ctx.prisma.membership.updateMany({
      where: { id: { in: [gone.membershipId, deleted.membershipId] } },
      data: { status: 'DEACTIVATED' },
    });
  });

  it('concurrent dispatchers send each pending email exactly once', async () => {
    // One acceptance per offer: every (recipient, subject) pair is then unique by construction.
    const seed = async () => {
      await giveAway([e1]);
      await giveAway([e2]);
      await giveAway([e1]);
      const count = (await pending()).length;
      expect(count).toBeGreaterThan(1);
      return count;
    };
    const assertOnce = (count: number) => {
      expect(mail.sent).toHaveLength(count);
      const pairs = mail.sent.map((s) => `${s.to}|${s.subject}`);
      expect(new Set(pairs).size).toBe(pairs.length);
    };

    const count = await seed();
    const [a, b] = await Promise.all([mailer.dispatchPending(), mailer.dispatchPending()]);
    expect(a + b).toBe(count);
    assertOnce(count);
    expect(await pending()).toEqual([]);

    // Small batches so both dispatchers really interleave on the same pending rows.
    mail.sent.length = 0;
    const again = await seed();
    let total = 0;
    for (;;) {
      const [x, y] = await Promise.all([mailer.dispatchPending(2), mailer.dispatchPending(2)]);
      if (x + y === 0) break;
      total += x + y;
    }
    expect(total).toBe(again);
    assertOnce(again);
  });

  it('a row that fails to build is logged (IDs only) and the rest of the batch is still sent', async () => {
    await giveAway([e1]);
    const rows = await pending();
    expect(rows.length).toBeGreaterThan(1);
    const bad = rows[0];
    const real = notificationMail.buildNotificationMail;
    const build = jest
      .spyOn(notificationMail, 'buildNotificationMail')
      .mockImplementation((args) => {
        if (args.recipientMembershipId === bad.recipientMembershipId && args.type === bad.type) {
          throw new Error(`malformed payload for ${args.to}`);
        }
        return real(args);
      });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const sent = await mailer.dispatchPending();
      expect(sent).toBe(rows.length - 1);
      expect(mail.sent).toHaveLength(rows.length - 1);
      expect(warn).toHaveBeenCalledWith({
        kind: bad.type,
        recipientMembershipId: bad.recipientMembershipId,
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain('@');
    } finally {
      build.mockRestore();
      warn.mockRestore();
    }
    expect(await pending()).toEqual([]);
  });

  describe('mail circuit open (SMTP outage)', () => {
    afterEach(() => jest.restoreAllMocks());

    it('claims nothing, so the rows wait for the circuit to close', async () => {
      await giveAway([e1]);
      const rows = await pending();
      jest.spyOn(mail, 'canSend').mockReturnValue(false);
      expect(await mailer.dispatchPending()).toBe(0);
      expect(await pending()).toHaveLength(rows.length);
      jest.restoreAllMocks();
      expect(await mailer.dispatchPending()).toBe(rows.length);
      expect(mail.sent).toHaveLength(rows.length);
    });

    it('opening mid-batch releases the untried rows; each email still goes out once', async () => {
      await giveAway([e1]);
      const rows = await pending();
      expect(rows.length).toBeGreaterThan(1);
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      // The first row is sent; the circuit opens before the second, so send refuses it untried.
      const send = mail.send.bind(mail);
      jest.spyOn(mail, 'send').mockImplementationOnce(send).mockResolvedValue('refused');
      expect(await mailer.dispatchPending()).toBe(1);
      expect(await pending()).toHaveLength(rows.length - 1);
      expect(warn).toHaveBeenCalledWith({ released: rows.length - 1, reason: 'circuit-open' });
      jest.restoreAllMocks();
      expect(await mailer.dispatchPending()).toBe(rows.length - 1);
      const pairs = mail.sent.map((s) => `${s.to}|${s.subject}`);
      expect(pairs).toHaveLength(rows.length);
      expect(new Set(pairs).size).toBe(rows.length);
    });

    it('a failed release is logged with IDs only and does not throw', async () => {
      await giveAway([e1]);
      const rows = await pending();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      // Fail the release, not the claim: the claim's update has already run when send is called.
      jest.spyOn(mail, 'send').mockImplementation(() => {
        jest
          .spyOn(ctx.prisma, '$executeRaw')
          .mockRejectedValueOnce(Object.assign(new Error('db down'), { code: 'P1001' }));
        return Promise.resolve('refused');
      });
      expect(await mailer.dispatchPending()).toBe(0);
      expect(warn).toHaveBeenCalledWith({
        notReleased: expect.arrayContaining(rows.map((r) => r.id)),
        reason: 'circuit-open',
        error: 'P1001',
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain('db down');
    });
  });

  it('rows written by expireDue are emailed', async () => {
    const { offerId } = await giveAway();
    await drain();
    await ctx.prisma.offer.update({
      where: { id: offerId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await app.get(OffersService).expireDue(new Date());

    const rows = (await pending()).filter((r) => r.type === 'OFFER_EXPIRED');
    expect(rows.length).toBeGreaterThan(0);
    await mailer.dispatchPending();
    for (const row of rows) {
      const recipient = await ctx.prisma.membership.findUniqueOrThrow({
        where: { id: row.recipientMembershipId },
        include: { user: true },
      });
      const subject = await subjectOf('OFFER_EXPIRED', row.payload as NotificationPayload);
      expect(mail.sent).toContainEqual(
        expect.objectContaining({ to: recipient.user!.email, subject }),
      );
      expect(mail.sent.find((s) => s.subject === subject)?.text).toContain(`/orgs/${orgId}/`);
    }
  });
  describe('named copy (names resolved at send time)', () => {
    /** A give-away by a fresh owner, accepted by a fresh "Lukas Named"; returns both + time. */
    const acceptedGiveAway = async () => {
      const seller = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Olga Owner',
        skillNames: ['Bar'],
      });
      const taker = await makeMember(ctx, orgId, {
        accessLevel: 'EMPLOYEE',
        name: 'Lukas Named',
        skillNames: ['Bar'],
      });
      const shiftId = await makeShift(seller.membershipId);
      const shift = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: shiftId } });
      const res = await api(app, seller.cookie).post(url()).send({ shiftId, kind: 'GIVE_AWAY' });
      expect(res.status).toBe(201);
      const acc = await api(app, taker.cookie).post(url(`/${res.body.id}/acceptances`));
      expect(acc.status).toBe(201);
      const time = formatShiftTime(shift.startAt.toISOString(), shift.endAt.toISOString(), TZ);
      return { seller, taker, time };
    };
    const retire = (...ms: Member[]) =>
      ctx.prisma.membership.updateMany({
        where: { id: { in: ms.map((m) => m.membershipId) } },
        data: { status: 'DEACTIVATED' },
      });

    it('the subject and heading name the person who acted', async () => {
      const { seller, taker, time } = await acceptedGiveAway();
      await mailer.dispatchPending();
      const to = await emailOf(seller);
      const sent = mail.sent.filter((s) => s.to === to);
      expect(sent.map((s) => s.subject)).toContain(
        `${orgName}: Lukas Named accepted your offer for ${time}`,
      );
      const one = sent.find((s) => s.subject.includes('Lukas Named accepted'))!;
      expect(one.html).toMatch(
        new RegExp(`<h1[^>]*>Lukas Named accepted your offer for ${time}\\.</h1>`),
      );
      expect(one.html).toContain('>Open ShiftSwap</a>');
      expect(one.text).toContain(`Lukas Named accepted your offer for ${time}.`);
      expect(one.text).toContain(`Open ShiftSwap: `);
      await retire(seller, taker);
    });

    it('a failed name lookup still sends the claimed batch, with the generic copy', async () => {
      const { seller, taker, time } = await acceptedGiveAway();
      const lookup = jest
        .spyOn(notificationNames, 'resolveNames')
        .mockRejectedValue(Object.assign(new Error('db down'), { code: 'P1001' }));
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        const rows = await pending();
        expect(await mailer.dispatchPending()).toBe(rows.length);
        const to = await emailOf(seller);
        expect(mail.sent.filter((s) => s.to === to).map((s) => s.subject)).toContain(
          `${orgName}: Someone accepted your offer for ${time}`,
        );
        // IDs and the error code only: never the message text.
        expect(warn).toHaveBeenCalledWith({ orgId, error: 'P1001' });
      } finally {
        lookup.mockRestore();
        warn.mockRestore();
      }
      await retire(seller, taker);
    });

    it('an actor who deleted their account before the send shows as "Deleted user"', async () => {
      const { seller, taker, time } = await acceptedGiveAway();
      await app.get(AccountService).deleteAccount(taker.userId!);
      await mailer.dispatchPending();
      const to = await emailOf(seller);
      const subjects = mail.sent.filter((s) => s.to === to).map((s) => s.subject);
      expect(subjects).toContain(`${orgName}: Deleted user accepted your offer for ${time}`);
      expect(subjects.join('\n')).not.toContain('Lukas Named');
      await retire(seller);
    });
  });

  it('outside NODE_ENV=test a successful write dispatches, linking to the x-app-origin', async () => {
    const live = await createApp({ env: { ...process.env, NODE_ENV: 'development' } });
    await live.init();
    try {
      const liveMail = live.get(MailService);
      const shiftId = await makeShift(owner.membershipId);
      const res = await api(live, owner.cookie)
        .post(url())
        .set('x-app-origin', TEST_ORIGIN)
        .send({ shiftId, kind: 'GIVE_AWAY' });
      expect(res.status).toBe(201);
      const deadline = Date.now() + 5000;
      while ((await pending()).length > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(await pending()).toEqual([]);
      const to = await emailOf(e1);
      const sent = liveMail.sent.find((s) => s.to === to);
      expect(sent?.text).toContain(`${TEST_ORIGIN}/orgs/${orgId}/offers`);
    } finally {
      await live.close();
    }
  });
  it('only signed-in requests set the deep-link origin (unauthenticated header ignored)', async () => {
    const saved = process.env.ALLOW_CODESPACE_ORIGINS;
    process.env.ALLOW_CODESPACE_ORIGINS = 'true';
    const live = await createApp({ env: { ...process.env, NODE_ENV: 'development' } });
    await live.init();
    try {
      const registry = live.get(AppOriginRegistry);
      const before = registry.baseUrl();
      const anon = await request(live.getHttpServer())
        .get('/health/live')
        .set('x-app-origin', 'https://attacker-5173.app.github.dev');
      expect(anon.status).toBe(200);
      expect(registry.baseUrl()).toBe(before);

      const authed = await api(live, owner.cookie)
        .get(`/api/v1/orgs/${orgId}/notifications`)
        .set('x-app-origin', 'https://real-5173.app.github.dev');
      expect(authed.status).toBe(200);
      expect(registry.baseUrl()).toBe('https://real-5173.app.github.dev');
    } finally {
      await live.close();
      if (saved === undefined) delete process.env.ALLOW_CODESPACE_ORIGINS;
      else process.env.ALLOW_CODESPACE_ORIGINS = saved;
    }
  });
});
