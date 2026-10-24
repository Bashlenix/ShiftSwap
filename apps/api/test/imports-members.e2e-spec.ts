import type { INestApplication } from '@nestjs/common';
import { api, createTestApp, makeMember, makeOrg, type TestCtx } from './helpers/test-app';

const HEADER = 'external_id,display_name,email,skills,weekly_limit_hours,access_level';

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

  it('defaults to a dry run and accepts text/plain', async () => {
    const res = await api(app, manager.cookie)
      .post(`/api/v1/orgs/${orgId}/imports/members`)
      .set('Content-Type', 'text/plain')
      .set('X-Forwarded-For', ip())
      .send(csv(',Someone New,,,,'));
    expect(res.status).toBe(200);
    expect(res.body.dryRun).toBe(true);
    expect(res.body.counts).toEqual({ create: 1, update: 0, unchanged: 0 });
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
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 0, column: 'email', code: 'MISSING_COLUMN' }),
      ]),
    );
  });

  const ruleCases: [string, () => string, string | null, string][] = [
    ['missing display_name', () => ',,,,,', 'display_name', 'REQUIRED'],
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
