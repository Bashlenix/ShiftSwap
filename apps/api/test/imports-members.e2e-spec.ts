import type { INestApplication } from '@nestjs/common';
import { createApp } from '../src/app.factory';
import { IMPORT_TX_TIMEOUT_MS } from '../src/imports/apply-retry';
import { MemberImportApplier } from '../src/imports/member-import.applier';
import * as adminLocks from '../src/members/admin-locks';
import { MembersController } from '../src/members/members.controller';
import { MembersService } from '../src/members/members.service';
import { MemberImportPlanner } from '../src/imports/member-import.planner';
import { MailService } from '../src/mail/mail.service';
import {
  api,
  createTestApp,
  makeMember,
  makeOrg,
  TEST_ORIGIN,
  type TestCtx,
} from './helpers/test-app';

const HEADER = 'external_id,display_name,email,skills,weekly_limit_hours,access_level';

/** Polls until `done()` holds (post-commit mails are sent in the background). */
async function waitFor(done: () => boolean, timeoutMs = 3000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > until) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('member CSV import: dry run (SDD §22)', () => {
  let ctx: TestCtx;
  let app: INestApplication;
  let orgId: string;
  let admin: { membershipId: string; cookie?: string };
  let manager: { membershipId: string; cookie?: string };
  let employee: { membershipId: string; cookie?: string };
  let existingId: string;
  let takenEmail: string;
  let n = 0;
  // A distinct client IP per request keeps the per-IP throttle out of unrelated tests.
  const ip = () => `10.2.${Math.floor(n / 250)}.${n++ % 250}`;
  const csv = (...lines: string[]) => [HEADER, ...lines].join('\n') + '\n';
  const post = (cookie: string | undefined, body: string, query = '', xff = ip()) =>
    api(app, cookie)
      .post(`/api/v1/orgs/${orgId}/imports/members${query}`)
      .set('Content-Type', 'text/csv')
      .set('X-Forwarded-For', xff)
      .send(body);
  const counts = async () => ({
    members: await ctx.prisma.membership.count({ where: { organizationId: orgId } }),
    invites: await ctx.prisma.invite.count({ where: { organizationId: orgId } }),
  });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    ({ orgId } = await makeOrg(ctx.prisma));
    admin = await makeMember(ctx, orgId, { accessLevel: 'ADMIN', name: 'Ada Admin' });
    manager = await makeMember(ctx, orgId, { accessLevel: 'MANAGER', skillNames: ['Kitchen'] });
    employee = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', name: 'Erik Employee' });
    await ctx.prisma.skill.create({ data: { organizationId: orgId, name: 'Bar' } });
    const kitchen = await ctx.prisma.skill.findFirstOrThrow({
      where: { organizationId: orgId, name: 'Kitchen' },
    });
    const existing = await ctx.prisma.membership.create({
      data: {
        organizationId: orgId,
        displayName: 'Existing Person',
        email: 'existing@shiftswap.test',
        accessLevel: 'EMPLOYEE',
        externalId: 'E-1',
        weeklyLimitMin: 1200,
        skills: { create: [{ skillId: kitchen.id }] },
      },
    });
    existingId = existing.id;
    await ctx.prisma.membership.create({
      data: {
        organizationId: orgId,
        displayName: 'Gone Person',
        email: 'gone@shiftswap.test',
        accessLevel: 'EMPLOYEE',
        externalId: 'GONE-1',
        status: 'DEACTIVATED',
      },
    });
    // A login whose user email differs from the membership email.
    const withLogin = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE' });
    takenEmail = (
      await ctx.prisma.membership.findUniqueOrThrow({
        where: { id: withLogin.membershipId },
        include: { user: true },
      })
    ).user!.email;
    await ctx.prisma.membership.update({
      where: { id: withLogin.membershipId },
      data: { email: 'other-address@shiftswap.test' },
    });
  });
  afterAll(async () => {
    await app?.close();
  });

  it('previews 2 creates and 1 update and writes nothing', async () => {
    const before = await counts();
    const res = await post(
      admin.cookie,
      csv(
        'N-1,New Person,new-person@shiftswap.test,kitchen;BAR,37.5,MANAGER',
        ',Placeholder Person,,,,',
        'E-1,Existing Person Renamed,,Kitchen,20,',
      ),
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      dryRun: true,
      counts: { create: 2, update: 1, unchanged: 0 },
      errors: [],
      warnings: [],
    });
    expect(await counts()).toEqual(before);
  });

  it('defaults to a dry run when dryRun is absent', async () => {
    const res = await api(app, manager.cookie)
      .post(`/api/v1/orgs/${orgId}/imports/members`)
      .set('Content-Type', 'text/csv')
      .set('X-Forwarded-For', ip())
      .send(csv(',Someone New,,,,'));
    expect(res.status).toBe(200);
    expect(res.body.dryRun).toBe(true);
    expect(res.body.counts).toEqual({ create: 1, update: 0, unchanged: 0 });
  });

  it('accepts only text/csv: a text/plain body is not parsed and answers 400 (both routes)', async () => {
    for (const kind of ['members', 'shifts']) {
      const before = await counts();
      const res = await api(app, manager.cookie)
        .post(`/api/v1/orgs/${orgId}/imports/${kind}?dryRun=false`)
        .set('Content-Type', 'text/plain')
        .set('X-Forwarded-For', ip())
        .send(csv(',Someone Plain,,,,'));
      expect([kind, res.status, res.body.error.code]).toEqual([kind, 400, 'VALIDATION_FAILED']);
      expect(await counts()).toEqual(before);
    }
  });

  it('rejects a dryRun value other than true/false with 400', async () => {
    const res = await post(manager.cookie, csv(',Someone,,,,'), '?dryRun=yes');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('counts a row equal to the stored member as unchanged', async () => {
    const res = await post(
      manager.cookie,
      csv('E-1,Existing Person,EXISTING@shiftswap.test,Kitchen,20,employee'),
    );
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ create: 0, update: 0, unchanged: 1 });
    expect(res.body.errors).toEqual([]);
  });

  it('reports file-level errors in the dry run', async () => {
    const res = await post(manager.cookie, 'external_id,display_name\n,X\n');
    expect(res.status).toBe(200);
    const missing = (column: string) => ({
      row: 0,
      column,
      code: 'MISSING_COLUMN',
      message: `Missing column "${column}".`,
    });
    expect(res.body.errors).toEqual([
      missing('email'),
      missing('skills'),
      missing('weekly_limit_hours'),
      missing('access_level'),
    ]);
    expect(res.body.counts).toEqual({ create: 0, update: 0, unchanged: 0 });
  });

  const ruleCases: [string, () => string, string | null, string][] = [
    // A row of only blanks is skipped (Excel padding); one other cell makes it a real row.
    ['missing display_name', () => 'X-1,,,,,', 'display_name', 'REQUIRED'],
    ['display_name over 80 chars', () => `,${'x'.repeat(81)},,,,`, 'display_name', 'TOO_LONG'],
    ['invalid email', () => ',Valid Name,not-an-email,,,', 'email', 'INVALID_FORMAT'],
    [
      'email of another member',
      () => ',Valid Name,Existing@ShiftSwap.test,,,',
      'email',
      'EMAIL_TAKEN',
    ],
    [
      'email of a deactivated member',
      () => ',Valid Name,gone@shiftswap.test,,,',
      'email',
      'EMAIL_TAKEN',
    ],
    [
      'email of a login',
      () => `,Valid Name,${takenEmail.toUpperCase()},,,`,
      'email',
      'EMAIL_TAKEN',
    ],
    ['unknown skill', () => ',Valid Name,,Kitchen;Juggling,,', 'skills', 'UNKNOWN_SKILL'],
    ['weekly limit below 1 h', () => ',Valid Name,,,0.5,', 'weekly_limit_hours', 'INVALID_FORMAT'],
    ['weekly limit above 80 h', () => ',Valid Name,,,81,', 'weekly_limit_hours', 'INVALID_FORMAT'],
    [
      'weekly limit with 2 decimals',
      () => ',Valid Name,,,10.25,',
      'weekly_limit_hours',
      'INVALID_FORMAT',
    ],
    [
      'weekly limit not a number',
      () => ',Valid Name,,,ten,',
      'weekly_limit_hours',
      'INVALID_FORMAT',
    ],
    ['unknown access level', () => ',Valid Name,,,,BOSS', 'access_level', 'INVALID_FORMAT'],
    [
      'changing a stored email',
      () => 'E-1,Existing Person,changed@shiftswap.test,,,',
      'email',
      'EMAIL_CHANGE_NOT_ALLOWED',
    ],
    ['updating a deactivated member', () => 'GONE-1,Gone Person,,,,', null, 'MEMBER_DEACTIVATED'],
    [
      'a MANAGER promoting EMPLOYEE to MANAGER',
      () => 'E-1,Existing Person,,Kitchen,20,MANAGER',
      'access_level',
      'ACCESS_LEVEL_FORBIDDEN',
    ],
    [
      'a MANAGER demoting MANAGER to EMPLOYEE',
      () => `shiftswap:${manager.membershipId},Some Manager,,,,EMPLOYEE`,
      'access_level',
      'ACCESS_LEVEL_FORBIDDEN',
    ],
  ];
  it.each(ruleCases)('%s gives its row error', async (_name, line, column, code) => {
    const res = await post(manager.cookie, csv(line()));
    expect(res.status).toBe(200);
    expect(res.body.errors).toEqual([{ row: 2, column, code, message: expect.any(String) }]);
    expect(res.body.counts).toEqual({ create: 0, update: 0, unchanged: 0 });
  });

  it('gives DUPLICATE_IN_FILE for a repeated external_id', async () => {
    const res = await post(manager.cookie, csv('X-9,First,,,,', 'X-9,Second,,,,'));
    expect(res.body.errors).toEqual([
      { row: 3, column: 'external_id', code: 'DUPLICATE_IN_FILE', message: expect.any(String) },
    ]);
    expect(res.body.counts).toEqual({ create: 1, update: 0, unchanged: 0 });
  });

  it('gives DUPLICATE_IN_FILE for a repeated email', async () => {
    const res = await post(
      manager.cookie,
      csv(',First,twin@shiftswap.test,,,', '', ',Second,TWIN@shiftswap.test,,,'),
    );
    expect(res.body.errors).toEqual([
      { row: 4, column: 'email', code: 'DUPLICATE_IN_FILE', message: expect.any(String) },
    ]);
  });

  it('warns POSSIBLE_DUPLICATE for a new row named like an active member', async () => {
    const res = await post(manager.cookie, csv(',erik employee,,,,', 'X-2,Gone Person,,,,'));
    expect(res.status).toBe(200);
    expect(res.body.errors).toEqual([]);
    expect(res.body.warnings).toEqual([
      { row: 2, code: 'POSSIBLE_DUPLICATE', message: expect.any(String) },
    ]);
    expect(res.body.counts).toEqual({ create: 2, update: 0, unchanged: 0 });
  });

  it('never warns POSSIBLE_DUPLICATE for the name of a DEACTIVATED member', async () => {
    const res = await post(manager.cookie, csv(',Gone Person,,,,'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      dryRun: true,
      counts: { create: 1, update: 0, unchanged: 0 },
      errors: [],
      warnings: [],
    });
  });

  it('reads a German decimal comma: "37,5" hours is 2250 minutes', async () => {
    const dry = await post(manager.cookie, csv('X-37,Part Timer,,,"37,5",'));
    expect(dry.body.errors).toEqual([]);
    expect(dry.body.counts).toEqual({ create: 1, update: 0, unchanged: 0 });
    const applied = await post(manager.cookie, csv('X-37,Part Timer,,,"37,5",'), '?dryRun=false');
    expect(applied.status).toBe(200);
    const stored = await ctx.prisma.membership.findFirstOrThrow({
      where: { organizationId: orgId, externalId: 'X-37' },
    });
    expect(stored.weeklyLimitMin).toBe(2250);
    // The stored 37.5 h is what the unchanged check compares against.
    const again = await post(manager.cookie, csv('X-37,Part Timer,,,"37,5",'));
    expect(again.body.counts).toEqual({ create: 0, update: 0, unchanged: 1 });
  });

  it('gives ACCESS_LEVEL_FORBIDDEN when a MANAGER imports an ADMIN', async () => {
    const res = await post(manager.cookie, csv(',New Boss,,,,admin'));
    expect(res.body.errors).toEqual([
      {
        row: 2,
        column: 'access_level',
        code: 'ACCESS_LEVEL_FORBIDDEN',
        message: expect.any(String),
      },
    ]);
  });

  it('gives LAST_ADMIN when the only admin is demoted', async () => {
    const res = await post(
      admin.cookie,
      csv(`shiftswap:${admin.membershipId},Ada Admin,,,,MANAGER`),
    );
    expect(res.body.errors).toEqual([
      { row: 2, column: 'access_level', code: 'LAST_ADMIN', message: expect.any(String) },
    ]);
  });

  it('lets a MANAGER keep the stored access level (unchanged)', async () => {
    const res = await post(manager.cookie, csv('E-1,Existing Person,,Kitchen,20,EMPLOYEE'));
    expect(res.body.errors).toEqual([]);
    expect(res.body.counts).toEqual({ create: 0, update: 0, unchanged: 1 });
  });

  it('matches shiftswap:<id> to the member', async () => {
    const res = await post(
      manager.cookie,
      csv(`shiftswap:${existingId},Existing Person,,Kitchen,20,`),
    );
    expect(res.body.counts).toEqual({ create: 0, update: 0, unchanged: 1 });
  });

  it('rejects an EMPLOYEE with 403', async () => {
    const res = await post(employee.cookie, csv(',Someone,,,,'));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects an EMPLOYEE with 403 before the size check, even for an oversized body', async () => {
    const big = csv(
      ...Array.from({ length: 30_000 }, (_, i) => `,Person ${i} ${'x'.repeat(30)},,,,`),
    );
    expect(Buffer.byteLength(big)).toBeGreaterThan(1_048_576);
    const res = await post(employee.cookie, big);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('maps a body over 1 MB to 422 IMPORT_INVALID / FILE_TOO_LARGE', async () => {
    const big = csv(
      ...Array.from({ length: 30_000 }, (_, i) => `,Person ${i} ${'x'.repeat(30)},,,,`),
    );
    expect(Buffer.byteLength(big)).toBeGreaterThan(1_048_576);
    const res = await post(manager.cookie, big);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IMPORT_INVALID');
    expect(res.body.error.details).toEqual({
      rows: [{ row: 0, column: null, code: 'FILE_TOO_LARGE', message: expect.any(String) }],
    });
  });

  it('still answers 401 before the size check without a session', async () => {
    const big = 'x'.repeat(1_100_000);
    const res = await post(undefined, big);
    expect(res.status).toBe(401);
  });

  it('is throttled to 10 requests per 60 s per client IP (429 on the 11th)', async () => {
    const fixed = '10.99.0.1';
    for (let i = 0; i < 10; i++) {
      expect((await post(manager.cookie, csv(',Someone,,,,'), '', fixed)).status).toBe(200);
    }
    const limited = await post(manager.cookie, csv(',Someone,,,,'), '', fixed);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect((await post(manager.cookie, csv(',Someone,,,,'), '', '10.99.0.2')).status).toBe(200);
  });
});

describe('member CSV import: apply (SDD §22)', () => {
  let ctx: TestCtx;
  let app: INestApplication;
  let orgId: string;
  let admin: { membershipId: string; cookie?: string };
  let manager: { membershipId: string; cookie?: string };
  let barId: string;
  let n = 0;
  const ip = () => `10.3.${Math.floor(n / 250)}.${n++ % 250}`;
  const csv = (...lines: string[]) => [HEADER, ...lines].join('\n') + '\n';
  const mail = () => app.get(MailService);
  const apply = (cookie: string | undefined, body: string, target = app) =>
    api(target, cookie)
      .post(`/api/v1/orgs/${orgId}/imports/members?dryRun=false`)
      .set('Content-Type', 'text/csv')
      .set('X-Forwarded-For', ip())
      .set('x-app-origin', TEST_ORIGIN)
      .send(body);
  const snapshot = async () => ({
    members: await ctx.prisma.membership.count({ where: { organizationId: orgId } }),
    invites: await ctx.prisma.invite.count({ where: { organizationId: orgId } }),
    audits: await ctx.prisma.auditLog.count({ where: { organizationId: orgId } }),
    mails: mail().sent.length,
  });
  const byExt = (externalId: string) =>
    ctx.prisma.membership.findFirstOrThrow({
      where: { organizationId: orgId, externalId },
      include: { skills: true, invites: true },
    });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    ({ orgId } = await makeOrg(ctx.prisma, { name: 'Cafe Import' }));
    admin = await makeMember(ctx, orgId, { accessLevel: 'ADMIN' });
    manager = await makeMember(ctx, orgId, { accessLevel: 'MANAGER', skillNames: ['Kitchen'] });
    barId = (await ctx.prisma.skill.create({ data: { organizationId: orgId, name: 'Bar' } })).id;
    const kitchen = await ctx.prisma.skill.findFirstOrThrow({
      where: { organizationId: orgId, name: 'Kitchen' },
    });
    await ctx.prisma.membership.createMany({
      data: [
        {
          organizationId: orgId,
          displayName: 'Existing Person',
          email: 'apply-existing@shiftswap.test',
          accessLevel: 'EMPLOYEE',
          externalId: 'E-1',
          weeklyLimitMin: 1200,
        },
        {
          organizationId: orgId,
          displayName: 'Pia Placeholder',
          accessLevel: 'EMPLOYEE',
          externalId: 'P-1',
        },
        {
          organizationId: orgId,
          displayName: 'Lea Level',
          accessLevel: 'EMPLOYEE',
          externalId: 'L-1',
        },
      ],
    });
    await ctx.prisma.membershipSkill.create({
      data: { membershipId: (await byExt('E-1')).id, skillId: kitchen.id },
    });
  });
  afterAll(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  const validFile = () =>
    csv(
      'N-1,Nora New,Nora@ShiftSwap.test,kitchen;BAR,37.5,MANAGER',
      'N-2,Paul Placeholder,,,,',
      'E-1,Existing Person,,Bar,10,',
    );

  it('applies a valid file in one transaction: creates, updates, invites and audits', async () => {
    const before = await snapshot();
    const auditsBefore = await ctx.prisma.auditLog.findMany({
      where: { organizationId: orgId },
      select: { id: true },
    });
    const res = await apply(manager.cookie, validFile());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      dryRun: false,
      counts: { create: 2, update: 1, unchanged: 0 },
      errors: [],
      warnings: [],
    });

    const nora = await byExt('N-1');
    expect(nora).toMatchObject({
      displayName: 'Nora New',
      email: 'nora@shiftswap.test',
      accessLevel: 'MANAGER',
      weeklyLimitMin: 2250,
      source: 'CSV',
      status: 'ACTIVE',
      userId: null,
    });
    expect(nora.skills.map((s) => s.skillId)).toContain(barId);
    expect(nora.skills).toHaveLength(2);
    expect(nora.invites).toHaveLength(1);

    const paul = await byExt('N-2');
    expect(paul).toMatchObject({ email: null, source: 'CSV', accessLevel: 'EMPLOYEE' });
    expect(paul.weeklyLimitMin).toBeNull();
    expect(paul.invites).toHaveLength(0);

    const existing = await byExt('E-1');
    expect(existing.skills.map((s) => s.skillId)).toEqual([barId]);
    expect(existing.weeklyLimitMin).toBe(600);
    expect(existing.source).toBe('MANUAL');

    await waitFor(() => mail().sent.length > before.mails);
    const sent = mail().sent.slice(before.mails);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('nora@shiftswap.test');
    expect(sent[0].text).toMatch(/http:\/\/localhost:5173\/invites\/[A-Za-z0-9_-]{43}/);

    const audits = await ctx.prisma.auditLog.findMany({
      where: { organizationId: orgId, id: { notIn: auditsBefore.map((a) => a.id) } },
    });
    expect(audits.map((a) => `${a.action}:${a.entityId}`).sort()).toEqual(
      [
        `member.created:${nora.id}`,
        `member.created:${paul.id}`,
        `member.updated:${existing.id}`,
        `invite.created:${nora.invites[0].id}`,
      ].sort(),
    );
    for (const a of audits) {
      expect(a.actorMembershipId).toBe(manager.membershipId);
      expect(a.metadata).toMatchObject({ source: 'CSV' });
      expect(JSON.stringify([a.metadata, a.before, a.after])).not.toMatch(
        /nora|Nora New|shiftswap\.test/i,
      );
    }
    expect(await snapshot()).toMatchObject({
      members: before.members + 2,
      invites: before.invites + 1,
    });
  });

  it('applying the same file again changes nothing and audits nothing', async () => {
    const before = await snapshot();
    const res = await apply(manager.cookie, validFile());
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ create: 0, update: 0, unchanged: 3 });
    expect(await snapshot()).toEqual(before);
  });

  it('a file with one bad row returns 422 IMPORT_INVALID and writes nothing', async () => {
    const before = await snapshot();
    const res = await apply(
      manager.cookie,
      csv('N-3,Valid Person,valid-3@shiftswap.test,,,', 'N-4,,,,,', 'E-1,Existing Person,,,,'),
    );
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IMPORT_INVALID');
    expect(res.body.error.details).toEqual({
      rows: [{ row: 3, column: 'display_name', code: 'REQUIRED', message: expect.any(String) }],
    });
    expect(await snapshot()).toEqual(before);
  });

  it('re-validates under its locks: a conflicting member created after the preview gives EMAIL_TAKEN', async () => {
    const file = csv('R-1,Rita Race,race@shiftswap.test,,,');
    const preview = await api(app, manager.cookie)
      .post(`/api/v1/orgs/${orgId}/imports/members?dryRun=true`)
      .set('Content-Type', 'text/csv')
      .set('X-Forwarded-For', ip())
      .send(file);
    expect(preview.body.errors).toEqual([]);
    const created = await api(app, manager.cookie)
      .post(`/api/v1/orgs/${orgId}/members`)
      .send({ displayName: 'Rita Manual', email: 'race@shiftswap.test' });
    expect(created.status).toBe(201);

    const before = await snapshot();
    const res = await apply(manager.cookie, file);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IMPORT_INVALID');
    expect(res.body.error.details.rows).toEqual([
      { row: 2, column: 'email', code: 'EMAIL_TAKEN', message: expect.any(String) },
    ]);
    expect(await snapshot()).toEqual(before);
  });

  /**
   * Runs `fn` right after the `call`-th planner call returns (1 = request level, 2 = first plan
   * inside the apply transaction, before any lock, 3 = the re-plan under the locks).
   */
  const afterPlanCall = (call: number, fn: () => Promise<unknown>) => {
    const planner = app.get(MemberImportPlanner);
    const original = planner.plan.bind(planner);
    let calls = 0;
    return jest.spyOn(planner, 'plan').mockImplementation(async (...args) => {
      const plan = await original(...args);
      if (++calls === call) await fn();
      return plan;
    });
  };
  const outsideMember = (data: { displayName: string; email?: string; externalId?: string }) =>
    ctx.prisma.membership.create({
      data: { organizationId: orgId, accessLevel: 'EMPLOYEE', ...data },
    });

  it('re-plans after taking its locks: a conflict landing before the locks gives EMAIL_TAKEN', async () => {
    const spy = afterPlanCall(2, () =>
      outsideMember({ displayName: 'Sam Sneaky', email: 'late-race@shiftswap.test' }),
    );
    try {
      const before = await snapshot();
      const res = await apply(manager.cookie, csv('R-2,Sam Late,late-race@shiftswap.test,,,'));
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('IMPORT_INVALID');
      expect(res.body.error.details.rows).toEqual([
        { row: 2, column: 'email', code: 'EMAIL_TAKEN', message: expect.any(String) },
      ]);
      expect(await snapshot()).toEqual({ ...before, members: before.members + 1 });
      expect(spy).toHaveBeenCalledTimes(3);
    } finally {
      spy.mockRestore();
    }
  });

  it('retries when the re-plan needs a lock it did not take (create became an update)', async () => {
    const spy = afterPlanCall(2, () =>
      outsideMember({ displayName: 'Lock Old', externalId: 'LC-1' }),
    );
    try {
      const res = await apply(manager.cookie, csv('LC-1,Lock New,,Bar,,'));
      expect(res.status).toBe(200);
      expect(res.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });
      // Request plan + (plan, re-plan) of the failed attempt + (plan, re-plan) of the retry.
      expect(spy).toHaveBeenCalledTimes(5);
      const lc = await ctx.prisma.membership.findMany({
        where: { organizationId: orgId, externalId: 'LC-1' },
        include: { skills: true },
      });
      expect(lc).toHaveLength(1);
      expect(lc[0]).toMatchObject({ displayName: 'Lock New', source: 'MANUAL' });
      expect(lc[0].skills.map((x) => x.skillId)).toEqual([barId]);
    } finally {
      spy.mockRestore();
    }
  });

  it('retries when another writer inserts the same new external_id after the re-plan', async () => {
    const spy = afterPlanCall(3, () =>
      outsideMember({ displayName: 'Dup Old', externalId: 'PK-1' }),
    );
    try {
      const res = await apply(manager.cookie, csv('PK-1,Dup New,,,,'));
      expect(res.status).toBe(200);
      expect(res.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });
      expect(spy).toHaveBeenCalledTimes(5);
      const pk = await ctx.prisma.membership.findMany({
        where: { organizationId: orgId, externalId: 'PK-1' },
      });
      expect(pk).toHaveLength(1);
      expect(pk[0].displayName).toBe('Dup New');
    } finally {
      spy.mockRestore();
    }
  });

  it('a transaction timeout gives 422 TOO_MANY_ROWS, writes nothing and is not retried', async () => {
    // A second app with a 300 ms transaction timeout (token IMPORT_TX_TIMEOUT_MS).
    const slowApp = await createApp({ env: { ...process.env, IMPORT_TX_TIMEOUT_MS: '300' } });
    await slowApp.init();
    expect(slowApp.get(IMPORT_TX_TIMEOUT_MS)).toBe(300);
    // Sleeps inside the transaction, after the first plan, past the shortened timeout.
    const planner = slowApp.get(MemberImportPlanner);
    const original = planner.plan.bind(planner);
    let calls = 0;
    const spy = jest.spyOn(planner, 'plan').mockImplementation(async (...args) => {
      const plan = await original(...args);
      if (++calls === 2) await new Promise((r) => setTimeout(r, 800));
      return plan;
    });
    const apply = (cookie: string | undefined, body: string) =>
      api(slowApp, cookie)
        .post(`/api/v1/orgs/${orgId}/imports/members?dryRun=false`)
        .set('Content-Type', 'text/csv')
        .set('X-Forwarded-For', ip())
        .send(body);
    try {
      const before = await snapshot();
      const res = await apply(manager.cookie, csv('TO-1,Tim Out,timeout@shiftswap.test,,,'));
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('IMPORT_INVALID');
      expect(res.body.error.details.rows).toEqual([
        {
          row: 0,
          column: null,
          code: 'TOO_MANY_ROWS',
          message: 'This file is too large to import at once. Split it into smaller files.',
        },
      ]);
      expect(spy).toHaveBeenCalledTimes(2);
      await new Promise((r) => setTimeout(r, 600)); // let the abandoned callback run out
      expect(await snapshot()).toEqual(before);
    } finally {
      spy.mockRestore();
      await slowApp.close();
    }
  });

  it('gives 503 SERVICE_UNAVAILABLE after three pool-exhaustion attempts, backing off 50 ms x attempt', async () => {
    const p2028 = Object.assign(
      new Error('Transaction API error: Unable to start a transaction in the given time.'),
      { code: 'P2028' },
    );
    const spy = jest.spyOn(ctx.prisma, '$transaction').mockRejectedValue(p2028);
    try {
      const t0 = Date.now();
      const res = await apply(manager.cookie, csv(',Busy Person,,,,'));
      const elapsed = Date.now() - t0;
      expect(res.status).toBe(503);
      expect(res.body.error).toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
        message: 'The server is busy. Please try again.',
      });
      expect(spy).toHaveBeenCalledTimes(3);
      expect(elapsed).toBeGreaterThanOrEqual(150); // 50 + 100 between the three attempts
    } finally {
      spy.mockRestore();
    }
  });

  it('two imports creating the same members in crossed order never fail with 500', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `X-${String(i).padStart(3, '0')}`);
    const rows = ids.map((id) => `${id},Crossed ${id},,,,`);
    const [a, b] = await Promise.all([
      apply(manager.cookie, csv(...rows)),
      apply(manager.cookie, csv(...[...rows].reverse())),
    ]);
    for (const res of [a, b]) expect([200, 409, 422]).toContain(res.status);
    expect([a.status, b.status]).toContain(200);
    expect(
      await ctx.prisma.membership.count({
        where: { organizationId: orgId, externalId: { in: ids } },
      }),
    ).toBe(ids.length);
  }, 30_000);

  it('does not hold the response for the invite mails, and sends them after commit', async () => {
    const service = mail();
    const original = service.send.bind(service);
    const spy = jest.spyOn(service, 'send').mockImplementation(async (msg) => {
      await new Promise((r) => setTimeout(r, 1500));
      return original(msg);
    });
    try {
      const before = service.sent.length;
      const started = Date.now();
      const res = await apply(
        manager.cookie,
        csv('S-1,Slow One,slow-1@shiftswap.test,,,', 'S-2,Slow Two,slow-2@shiftswap.test,,,'),
      );
      expect(res.status).toBe(200);
      expect(Date.now() - started).toBeLessThan(1500);
      expect(service.sent.length).toBe(before);
      await waitFor(() => service.sent.length === before + 2, 6000);
      expect(
        service.sent
          .slice(before)
          .map((m) => m.to)
          .sort(),
      ).toEqual(['slow-1@shiftswap.test', 'slow-2@shiftswap.test']);
    } finally {
      spy.mockRestore();
    }
  }, 15_000);

  it('setting an email on a placeholder issues an invite', async () => {
    const before = await snapshot();
    const res = await apply(manager.cookie, csv('P-1,Pia Placeholder,pia@shiftswap.test,,,'));
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });
    const pia = await byExt('P-1');
    expect(pia.email).toBe('pia@shiftswap.test');
    expect(pia.invites).toHaveLength(1);
    await waitFor(() => mail().sent.length > before.mails);
    const sent = mail().sent.slice(before.mails);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('pia@shiftswap.test');
    const audits = await ctx.prisma.auditLog.findMany({
      where: { organizationId: orgId, entityId: { in: [pia.id, pia.invites[0].id] } },
    });
    expect(audits.map((a) => a.action).sort()).toEqual(['invite.created', 'member.updated']);
    for (const a of audits) expect(a.metadata).toMatchObject({ source: 'CSV' });
  });

  it('a different email on a member that has one gives EMAIL_CHANGE_NOT_ALLOWED', async () => {
    const before = await snapshot();
    const res = await apply(manager.cookie, csv('P-1,Pia Placeholder,other@shiftswap.test,,,'));
    expect(res.status).toBe(422);
    expect(res.body.error.details.rows).toEqual([
      { row: 2, column: 'email', code: 'EMAIL_CHANGE_NOT_ALLOWED', message: expect.any(String) },
    ]);
    expect(await snapshot()).toEqual(before);
  });

  it('an admin changes an access level; an empty cell keeps it', async () => {
    const res = await apply(admin.cookie, csv('L-1,Lea Level,,,,MANAGER'));
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });
    expect((await byExt('L-1')).accessLevel).toBe('MANAGER');

    const keep = await apply(admin.cookie, csv('L-1,Lea Renamed,,,,'));
    expect(keep.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });
    expect(await byExt('L-1')).toMatchObject({
      displayName: 'Lea Renamed',
      accessLevel: 'MANAGER',
    });
  });

  it('builds the invite link from a trusted x-app-origin header', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, ALLOW_CODESPACE_ORIGINS: 'true' };
    delete env.CODESPACE_NAME;
    delete env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN;
    const csApp = await createApp({ env });
    await csApp.init();
    try {
      const origin = 'https://my-space-5173.app.github.dev';
      const csMail = csApp.get(MailService);
      const before = csMail.sent.length;
      const res = await api(csApp, manager.cookie)
        .post(`/api/v1/orgs/${orgId}/imports/members?dryRun=false`)
        .set('Content-Type', 'text/csv')
        .set('X-Forwarded-For', ip())
        .set('x-app-origin', origin)
        .send(csv('O-1,Otto Origin,otto@shiftswap.test,,,'));
      expect(res.status).toBe(200);
      await waitFor(() => csMail.sent.length > before);
      const sent = csMail.sent.slice(before);
      expect(sent).toHaveLength(1);
      expect(sent[0].text).toContain(`${origin}/invites/`);
    } finally {
      await csApp.close();
    }
  });
});

describe('member CSV import: large file', () => {
  let ctx: TestCtx;
  let app: INestApplication;
  let orgId: string;
  let manager: { membershipId: string; cookie?: string };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    ({ orgId } = await makeOrg(ctx.prisma));
    manager = await makeMember(ctx, orgId, { accessLevel: 'MANAGER', skillNames: ['Kitchen'] });
  });
  afterAll(async () => {
    await app?.close();
  });

  it('applies 5,000 rows (a third with emails) within 30 s', async () => {
    const rows = Array.from({ length: 5000 }, (_, i) =>
      i % 3 === 0
        ? `BIG-${i},Big Person ${i},big-${i}@shiftswap.test,Kitchen,20,`
        : `BIG-${i},Big Person ${i},,,,`,
    );
    const mailService = app.get(MailService);
    const mailsBefore = mailService.sent.length;
    const started = Date.now();
    const res = await api(app, manager.cookie)
      .post(`/api/v1/orgs/${orgId}/imports/members?dryRun=false`)
      .set('Content-Type', 'text/csv')
      .set('X-Forwarded-For', '10.4.0.1')
      .send([HEADER, ...rows].join('\n') + '\n');
    const elapsed = Date.now() - started;
    // Measured time for the report.
    console.log(`5,000-row apply took ${elapsed} ms`);
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ create: 5000, update: 0, unchanged: 0 });
    expect(elapsed).toBeLessThan(30_000);
    expect(await ctx.prisma.invite.count({ where: { organizationId: orgId } })).toBe(1667);
    await waitFor(() => mailService.sent.length >= mailsBefore + 1667, 60_000);
  }, 120_000);
});

describe('member CSV import: admin rules and providers (Plan 6 Task 4)', () => {
  let ctx: TestCtx;
  let app: INestApplication;
  let orgId: string;
  let admin: { membershipId: string; cookie?: string };
  let adminB: string;
  let carlId: string;
  let employeeId: string;
  let n = 0;
  const ip = () => `10.7.${Math.floor(n / 250)}.${n++ % 250}`;
  const csv = (...lines: string[]) => [HEADER, ...lines].join('\n') + '\n';
  const post = (body: string, query = '') =>
    api(app, admin.cookie)
      .post(`/api/v1/orgs/${orgId}/imports/members${query}`)
      .set('Content-Type', 'text/csv')
      .set('X-Forwarded-For', ip())
      .send(body);
  const ref = (id: string, name: string, level: string) => `shiftswap:${id},${name},,,,${level}`;

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    ({ orgId } = await makeOrg(ctx.prisma));
    admin = await makeMember(ctx, orgId, { accessLevel: 'ADMIN', name: 'Ada A' });
    adminB = (await makeMember(ctx, orgId, { accessLevel: 'ADMIN', name: 'Bea B' })).membershipId;
    carlId = (await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', name: 'Carl C' }))
      .membershipId;
    employeeId = (await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', name: 'Eve E' }))
      .membershipId;
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await app?.close();
  });

  it('checks LAST_ADMIN once against the final admin set: demote both, promote Carl, any order', async () => {
    const a = ref(admin.membershipId, 'Ada A', 'MANAGER');
    const b = ref(adminB, 'Bea B', 'MANAGER');
    const c = ref(carlId, 'Carl C', 'ADMIN');
    for (const rows of [
      [a, b, c],
      [c, a, b],
      [a, c, b],
    ]) {
      const res = await post(csv(...rows));
      expect(res.body.errors).toEqual([]);
    }
  });

  it('gives LAST_ADMIN on the row that empties the set when both admins are demoted', async () => {
    const res = await post(
      csv(ref(admin.membershipId, 'Ada A', 'MANAGER'), ref(adminB, 'Bea B', 'MANAGER')),
    );
    expect(res.body.errors).toEqual([
      { row: 3, column: 'access_level', code: 'LAST_ADMIN', message: expect.any(String) },
    ]);
  });

  it('demotes two of three admins in one file: no LAST_ADMIN, one admin left', async () => {
    const org = (await makeOrg(ctx.prisma)).orgId;
    const boss = await makeMember(ctx, org, { accessLevel: 'ADMIN', name: 'Ada One' });
    const two = (await makeMember(ctx, org, { accessLevel: 'ADMIN', name: 'Bea Two' }))
      .membershipId;
    const three = (await makeMember(ctx, org, { accessLevel: 'ADMIN', name: 'Cy Three' }))
      .membershipId;
    const postTo = (body: string, query: string) =>
      api(app, boss.cookie)
        .post(`/api/v1/orgs/${org}/imports/members${query}`)
        .set('Content-Type', 'text/csv')
        .set('X-Forwarded-For', ip())
        .send(body);
    const demoteTwo = csv(
      ref(boss.membershipId, 'Ada One', 'MANAGER'),
      ref(two, 'Bea Two', 'MANAGER'),
    );
    // Demoting all three in one file empties the set: LAST_ADMIN on the last row only.
    const all = await postTo(
      csv(
        ref(boss.membershipId, 'Ada One', 'MANAGER'),
        ref(two, 'Bea Two', 'MANAGER'),
        ref(three, 'Cy Three', 'MANAGER'),
      ),
      '',
    );
    expect(all.body.errors).toEqual([
      { row: 4, column: 'access_level', code: 'LAST_ADMIN', message: expect.any(String) },
    ]);
    const dry = await postTo(demoteTwo, '');
    expect(dry.body).toEqual({
      dryRun: true,
      counts: { create: 0, update: 2, unchanged: 0 },
      errors: [],
      warnings: [],
    });
    const applied = await postTo(demoteTwo, '?dryRun=false');
    expect(applied.status).toBe(200);
    const levels = await ctx.prisma.membership.findMany({
      where: { organizationId: org },
      orderBy: { displayName: 'asc' },
      select: { displayName: true, accessLevel: true },
    });
    expect(levels).toEqual([
      { displayName: 'Ada One', accessLevel: 'MANAGER' },
      { displayName: 'Bea Two', accessLevel: 'MANAGER' },
      { displayName: 'Cy Three', accessLevel: 'ADMIN' },
    ]);
  });

  it('takes the admin locks only when a planned level differs from the stored one', async () => {
    const spy = jest.spyOn(adminLocks, 'lockMembersAndAdmins');
    const lastFlag = () => spy.mock.calls.at(-1)?.[3];
    const same = await post(
      csv(ref(employeeId, 'Eve Renamed', 'EMPLOYEE'), ref(admin.membershipId, 'Ada A', 'ADMIN')),
      '?dryRun=false',
    );
    expect(same.status).toBe(200);
    expect(lastFlag()).toBe(false);
    const changed = await post(csv(ref(employeeId, 'Eve Renamed', 'MANAGER')), '?dryRun=false');
    expect(changed.status).toBe(200);
    expect(lastFlag()).toBe(true);
  });

  it('retries instead of a stale LAST_ADMIN when the admin set moves before the admin locks', async () => {
    const { orgId: org2 } = await makeOrg(ctx.prisma);
    const ada = await makeMember(ctx, org2, { accessLevel: 'ADMIN', name: 'Ada Two' });
    const x = await makeMember(ctx, org2, { accessLevel: 'EMPLOYEE', name: 'Xena X' });
    const level = (id: string, accessLevel: 'ADMIN' | 'MANAGER') =>
      ctx.prisma.membership.update({ where: { id }, data: { accessLevel } });
    const planner = app.get(MemberImportPlanner);
    const original = planner.plan.bind(planner);
    const hooks: Record<number, () => Promise<unknown>> = {
      // First plan in the transaction (no level change, so no admin lock yet): outside, Ada is
      // demoted and Xena promoted. The re-plan then reads {Xena} and would demote her: LAST_ADMIN.
      2: async () => {
        await level(ada.membershipId, 'MANAGER');
        await level(x.membershipId, 'ADMIN');
      },
      // After that stale re-plan: the admin set moves again, Ada is back.
      3: () => level(ada.membershipId, 'ADMIN'),
    };
    let calls = 0;
    const spy = jest.spyOn(planner, 'plan').mockImplementation(async (...args) => {
      const plan = await original(...args);
      await hooks[++calls]?.();
      return plan;
    });
    try {
      const res = await api(app, ada.cookie)
        .post(`/api/v1/orgs/${org2}/imports/members?dryRun=false`)
        .set('Content-Type', 'text/csv')
        .set('X-Forwarded-For', ip())
        .send(csv(ref(x.membershipId, 'Xena X', 'EMPLOYEE')));
      expect(res.status).toBe(200);
      expect(res.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });
      expect(spy).toHaveBeenCalledTimes(5); // request plan + 2 x (plan, re-plan)
      const stored = await ctx.prisma.membership.findUniqueOrThrow({
        where: { id: x.membershipId },
      });
      expect(stored.accessLevel).toBe('EMPLOYEE');
    } finally {
      spy.mockRestore();
    }
  });

  it('a real LAST_ADMIN found inside the transaction returns 422 after one bounded retry', async () => {
    const { orgId: org3 } = await makeOrg(ctx.prisma);
    const ada = await makeMember(ctx, org3, { accessLevel: 'ADMIN', name: 'Ada Three' });
    const bea = await makeMember(ctx, org3, { accessLevel: 'ADMIN', name: 'Bea Three' });
    const planner = app.get(MemberImportPlanner);
    const original = planner.plan.bind(planner);
    let calls = 0;
    const spy = jest.spyOn(planner, 'plan').mockImplementation(async (...args) => {
      const plan = await original(...args);
      // After the clean request-level plan, Ada is demoted outside: Bea becomes the sole admin.
      if (++calls === 1) {
        await ctx.prisma.membership.update({
          where: { id: ada.membershipId },
          data: { accessLevel: 'MANAGER' },
        });
      }
      return plan;
    });
    try {
      const before = await ctx.prisma.auditLog.count({ where: { organizationId: org3 } });
      const res = await api(app, ada.cookie)
        .post(`/api/v1/orgs/${org3}/imports/members?dryRun=false`)
        .set('Content-Type', 'text/csv')
        .set('X-Forwarded-For', ip())
        .send(csv(ref(bea.membershipId, 'Bea Three', 'MANAGER')));
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('IMPORT_INVALID');
      expect(res.body.error.details.rows).toEqual([
        { row: 2, column: 'access_level', code: 'LAST_ADMIN', message: expect.any(String) },
      ]);
      // Request plan + (plan, re-plan) with stale admins + (plan, re-plan) with the admins locked.
      expect(spy).toHaveBeenCalledTimes(5);
      const stored = await ctx.prisma.membership.findUniqueOrThrow({
        where: { id: bea.membershipId },
      });
      expect(stored.accessLevel).toBe('ADMIN');
      expect(await ctx.prisma.auditLog.count({ where: { organizationId: org3 } })).toBe(before);
    } finally {
      spy.mockRestore();
    }
  });

  it('shares ONE MembersService between the members controller and the import applier', () => {
    const controller = app.get(MembersController, { strict: false }) as unknown as {
      members: unknown;
    };
    const applier = app.get(MemberImportApplier) as unknown as { members: unknown };
    expect(controller.members).toBeInstanceOf(MembersService);
    expect(applier.members).toBe(controller.members);
  });
});
