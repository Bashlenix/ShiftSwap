import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { ImportResultDto } from '@shiftswap/shared';
import { api, createTestApp, type TestCtx } from './helpers/test-app';
import { DEMO_PASSWORD } from '../src/seed/demo-data';
import { seedDemo } from '../src/seed/seed-demo';

const demoFile = (name: string) =>
  readFileSync(join(__dirname, '../../../docs/demo', name), 'utf8');

describe('sample CSV files against the demo seed', () => {
  let ctx: TestCtx;
  let app: INestApplication;
  let orgId: string;
  let cookie: string;
  let n = 0;
  const post = (kind: 'members' | 'shifts', body: string, dryRun: boolean) =>
    api(app, cookie)
      .post(`/api/v1/orgs/${orgId}/imports/${kind}?dryRun=${dryRun}`)
      .set('Content-Type', 'text/csv')
      .set('X-Forwarded-For', `10.7.0.${n++}`)
      .send(body);

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    await seedDemo(ctx.prisma, ctx.auth);
    orgId = (await ctx.prisma.organization.findFirstOrThrow({ where: { name: 'Café Lindenhof' } }))
      .id;
    const { headers } = await ctx.auth.api.signInEmail({
      body: { email: 'tom@shiftswap.test', password: DEMO_PASSWORD },
      returnHeaders: true,
    });
    cookie = headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
  });
  afterAll(async () => {
    await app?.close();
  });

  it('dry-runs members.csv with no errors or warnings', async () => {
    const res = await post('members', demoFile('members.csv'), true).expect(200);
    const body = res.body as ImportResultDto;
    expect(body.errors).toEqual([]);
    expect(body.warnings).toEqual([]);
    expect(body.counts).toEqual({ create: 2, update: 1, unchanged: 0 });
  });

  it('dry-runs shifts.csv with no errors or warnings', async () => {
    const res = await post('shifts', demoFile('shifts.csv'), true).expect(200);
    const body = res.body as ImportResultDto;
    expect(body.errors).toEqual([]);
    expect(body.warnings).toEqual([]);
    expect(body.counts).toEqual({ create: 2, update: 1, unchanged: 0 });
  });

  it('applies both files and writes the expected records', async () => {
    await post('members', demoFile('members.csv'), false).expect(200);
    await post('shifts', demoFile('shifts.csv'), false).expect(200);

    const nina = await ctx.prisma.membership.findFirstOrThrow({
      where: { organizationId: orgId, email: 'nina@shiftswap.test' },
    });
    expect(nina.accessLevel).toBe('EMPLOYEE');
    expect(nina.userId).toBeNull();
    expect(nina.source).toBe('CSV');
    expect(await ctx.prisma.invite.count({ where: { membershipId: nina.id } })).toBe(1);

    const placeholder = await ctx.prisma.membership.findFirstOrThrow({
      where: { organizationId: orgId, source: 'CSV', email: null },
    });
    expect(placeholder.userId).toBeNull();

    const anna = await ctx.prisma.membership.findFirstOrThrow({
      where: { organizationId: orgId, externalId: 'E-003' },
    });
    expect(anna.weeklyLimitMin).toBe(25 * 60);

    const created = await ctx.prisma.shift.findMany({
      where: { organizationId: orgId, source: 'CSV' },
      orderBy: { startAt: 'asc' },
    });
    expect(created).toHaveLength(2);
    const overnight = created.find((s) => s.endAt.getUTCDate() !== s.startAt.getUTCDate())!;
    expect(overnight).toBeDefined();
    for (const s of created) expect(s.startAt.getUTCFullYear()).toBe(2030);

    const s1007 = await ctx.prisma.shift.findFirstOrThrow({
      where: { organizationId: orgId, externalId: 'S-1007' },
      include: { assignedMembership: true },
    });
    expect(s1007.startAt.getUTCFullYear()).toBe(2030);
    expect(s1007.assignedMembership?.displayName).toBe('Tom Becker');
    expect(s1007.source).toBe('MANUAL');
    // June is CEST (UTC+2): 11:00-17:00 Berlin.
    expect(s1007.startAt.toISOString()).toBe('2030-06-13T09:00:00.000Z');
    expect(s1007.endAt.toISOString()).toBe('2030-06-13T15:00:00.000Z');

    // Overnight: 22:00 on 06-12 to 06:00 on 06-13 Berlin.
    const s2002 = await ctx.prisma.shift.findFirstOrThrow({
      where: { organizationId: orgId, externalId: 'S-2002' },
    });
    expect(s2002.startAt.toISOString()).toBe('2030-06-12T20:00:00.000Z');
    expect(s2002.endAt.toISOString()).toBe('2030-06-13T04:00:00.000Z');
  });

  it('re-dry-runs both files after the apply: everything unchanged', async () => {
    const unchanged = { create: 0, update: 0, unchanged: 3 };
    for (const kind of ['members', 'shifts'] as const) {
      const res = await post(kind, demoFile(`${kind}.csv`), true).expect(200);
      const body = res.body as ImportResultDto;
      expect(body.errors).toEqual([]);
      expect(body.warnings).toEqual([]);
      expect(body.counts).toEqual(unchanged);
    }
  });
});
