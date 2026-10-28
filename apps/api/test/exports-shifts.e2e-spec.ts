import type { INestApplication } from '@nestjs/common';
import { parse } from 'csv-parse/sync';
import { SHIFT_CSV_COLUMNS } from '@shiftswap/shared';
import { api, createTestApp, makeMember, makeOrg, type TestCtx } from './helpers/test-app';

const HEADER = SHIFT_CSV_COLUMNS.join(',');

describe('shift CSV export (SDD §22)', () => {
  let ctx: TestCtx;
  let app: INestApplication;
  let orgId: string;
  let manager: { membershipId: string; cookie?: string };
  let employee: { membershipId: string; cookie?: string };
  let annaId: string;
  let benId: string;
  let deletedId: string;
  let n = 0;
  const ip = () => `10.6.${Math.floor(n / 250)}.${n++ % 250}`;
  const get = (cookie: string | undefined, query: string) =>
    api(app, cookie).get(`/api/v1/orgs/${orgId}/exports/shifts${query}`).buffer(true);
  const exportText = async (from: string, to: string) => {
    const res = await get(manager.cookie, `?from=${from}&to=${to}`);
    expect(res.status).toBe(200);
    return res.text;
  };
  const rows = (text: string) =>
    parse(text, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
  const dryRun = (text: string) =>
    api(app, manager.cookie)
      .post(`/api/v1/orgs/${orgId}/imports/shifts?dryRun=true`)
      .set('Content-Type', 'text/csv')
      .set('X-Forwarded-For', ip())
      .send(text);
  const shift = (data: {
    startAt: string;
    endAt: string;
    externalId?: string;
    assignedMembershipId?: string;
    notes?: string;
    location?: string;
    skills?: string[];
    deletedAt?: Date;
  }) =>
    ctx.prisma.shift.create({
      data: {
        organizationId: orgId,
        startAt: new Date(data.startAt),
        endAt: new Date(data.endAt),
        externalId: data.externalId ?? null,
        assignedMembershipId: data.assignedMembershipId ?? null,
        notes: data.notes ?? null,
        location: data.location ?? null,
        deletedAt: data.deletedAt ?? null,
        skills: { create: (data.skills ?? []).map((skillId) => ({ skillId })) },
      },
    });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    ({ orgId } = await makeOrg(ctx.prisma)); // Europe/Berlin
    manager = await makeMember(ctx, orgId, { accessLevel: 'MANAGER' });
    employee = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE' });
    const kitchen = await ctx.prisma.skill.create({
      data: { organizationId: orgId, name: 'Kitchen' },
    });
    const bar = await ctx.prisma.skill.create({ data: { organizationId: orgId, name: 'Bar' } });
    const mk = (displayName: string, externalId: string | null) =>
      ctx.prisma.membership.create({
        data: { organizationId: orgId, displayName, accessLevel: 'EMPLOYEE', externalId },
      });
    annaId = (await mk('Anna Secret', 'A-1')).id;
    benId = (await mk('Ben Secret', null)).id;

    // Week 2027-01-04 (Mon) … 2027-01-10 (Sun), Berlin = UTC+1.
    await shift({
      startAt: '2027-01-04T07:00:00Z', // Mon 08:00–16:00
      endAt: '2027-01-04T15:00:00Z',
      externalId: 'W-1',
      assignedMembershipId: annaId,
      skills: [kitchen.id, bar.id],
      location: 'Main, Hall',
      notes: '=SUM(A1)',
    });
    await shift({
      startAt: '2027-01-05T07:00:00Z', // Tue 08:00–16:00, no external id, Ben has none either
      endAt: '2027-01-05T15:00:00Z',
      assignedMembershipId: benId,
      notes: '-late',
    });
    await shift({
      startAt: '2027-01-05T21:00:00Z', // Tue 22:00 → Wed 06:00, unassigned
      endAt: '2027-01-06T05:00:00Z',
      externalId: 'W-3',
    });
    await shift({
      startAt: '2027-01-06T09:00:00Z', // Wed 10:00–14:00, nothing set
      endAt: '2027-01-06T13:00:00Z',
    });
    await shift({
      startAt: '2027-01-07T09:00:00Z', // Thu 10:00–14:00
      endAt: '2027-01-07T13:00:00Z',
      assignedMembershipId: annaId,
      skills: [bar.id],
      notes: 'say "hi"\nsecond line',
    });
    await shift({
      startAt: '2027-01-08T09:00:00Z',
      endAt: '2027-01-08T13:00:00Z',
      notes: '@home',
    });
    await shift({
      startAt: '2027-01-09T09:00:00Z',
      endAt: '2027-01-09T13:00:00Z',
      notes: '+49 170',
    });
    deletedId = (
      await shift({
        startAt: '2027-01-06T15:00:00Z',
        endAt: '2027-01-06T17:00:00Z',
        externalId: 'DEL',
        deletedAt: new Date(),
      })
    ).id;
    // Range edges: 23:30 local on the 10th is in; 00:00 local on the 11th is out.
    await shift({
      startAt: '2027-01-10T22:30:00Z',
      endAt: '2027-01-11T02:30:00Z',
      externalId: 'EDGE-IN',
    });
    await shift({
      startAt: '2027-01-10T23:00:00Z',
      endAt: '2027-01-11T03:00:00Z',
      externalId: 'EDGE-OUT',
    });
  });
  afterAll(async () => {
    await app?.close();
  });

  it('sends a CSV attachment with the shift columns only', async () => {
    const res = await get(manager.cookie, '?from=2027-01-04&to=2027-01-10');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="shifts-2027-01-04-to-2027-01-10.csv"',
    );
    expect(res.text.split('\n')[0]).toBe(HEADER);
    expect(res.text).not.toContain('Secret');
    expect(res.text).not.toContain(deletedId);
    expect(res.text).not.toContain('DEL');
  });

  it('lists the shifts that start in the local range, ordered, without deleted ones', async () => {
    const list = rows(await exportText('2027-01-04', '2027-01-10'));
    expect(list.map((r) => `${r.date} ${r.start}`)).toEqual([
      '2027-01-04 08:00',
      '2027-01-05 08:00',
      '2027-01-05 22:00',
      '2027-01-06 10:00',
      '2027-01-07 10:00',
      '2027-01-08 10:00',
      '2027-01-09 10:00',
      '2027-01-10 23:30',
    ]);
    expect(list[0]).toEqual({
      external_id: 'W-1',
      date: '2027-01-04',
      start: '08:00',
      end: '16:00',
      required_skills: 'Bar;Kitchen',
      assignee_external_id: 'A-1',
      location: 'Main, Hall',
      notes: "'=SUM(A1)",
    });
    const next = rows(await exportText('2027-01-11', '2027-01-11'));
    expect(next.map((r) => r.external_id)).toEqual(['EDGE-OUT']);
  });

  it('exports an overnight shift with end before start', async () => {
    const overnight = rows(await exportText('2027-01-05', '2027-01-05')).find(
      (r) => r.external_id === 'W-3',
    );
    expect(overnight).toMatchObject({ date: '2027-01-05', start: '22:00', end: '06:00' });
  });

  it('prefixes cells that start with = + - @ so spreadsheets do not run them', async () => {
    const list = rows(await exportText('2027-01-04', '2027-01-10'));
    const notes = list.map((r) => r.notes);
    expect(notes).toEqual(
      expect.arrayContaining([
        "'=SUM(A1)",
        "'-late",
        "'@home",
        "'+49 170",
        'say "hi"\nsecond line',
      ]),
    );
  });

  it('falls back to shiftswap:<id> for a shift or an assignee without an external id', async () => {
    const list = rows(await exportText('2027-01-04', '2027-01-10'));
    const ben = list.find((r) => r.date === '2027-01-05' && r.start === '08:00')!;
    const stored = await ctx.prisma.shift.findFirstOrThrow({
      where: { organizationId: orgId, assignedMembershipId: benId },
    });
    expect(ben.external_id).toBe(`shiftswap:${stored.id}`);
    expect(ben.assignee_external_id).toBe(`shiftswap:${benId}`);
  });

  it('rejects a reversed range, a range over 366 days and bad dates with 400', async () => {
    for (const q of [
      '?from=2027-01-10&to=2027-01-04',
      '?from=2026-01-01&to=2027-01-02', // 367 days
      '?from=2027-1-4&to=2027-01-10',
      '?from=2027-02-30&to=2027-03-01',
      '?from=2027-01-04',
      '',
    ]) {
      const res = await get(manager.cookie, q);
      expect([q, res.status, res.body.error?.code]).toEqual([q, 400, 'VALIDATION_FAILED']);
    }
    expect((await get(manager.cookie, '?from=2026-01-01&to=2027-01-01')).status).toBe(200); // 366
  });

  it('is manager-only', async () => {
    expect((await get(employee.cookie, '?from=2027-01-04&to=2027-01-10')).status).toBe(403);
    expect((await get(undefined, '?from=2027-01-04&to=2027-01-10')).status).toBe(401);
  });

  it('re-imports as unchanged for every row (no errors, no warnings)', async () => {
    const text = await exportText('2027-01-04', '2027-01-10');
    const res = await dryRun(text);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      dryRun: true,
      counts: { create: 0, update: 0, unchanged: 8 },
      errors: [],
      warnings: [],
    });
  });

  it('re-imports as unchanged notes that start with a quote or dash, and values with trailing spaces', async () => {
    // Own week (2027-02-01 … 02-07) so the 8-row week above keeps its counts.
    await shift({
      startAt: '2027-02-01T09:00:00Z',
      endAt: '2027-02-01T13:00:00Z',
      externalId: 'Q-1',
      notes: "'=x",
    });
    await shift({
      startAt: '2027-02-02T09:00:00Z',
      endAt: '2027-02-02T13:00:00Z',
      externalId: 'Q-2',
      notes: "'-late",
    });
    await shift({
      startAt: '2027-02-03T09:00:00Z',
      endAt: '2027-02-03T13:00:00Z',
      externalId: 'Q-3',
      notes: 'Bring keys ',
      location: 'Back door ',
    });
    const text = await exportText('2027-02-01', '2027-02-07');
    expect(rows(text).map((r) => r.notes)).toEqual(["''=x", "''-late", 'Bring keys ']);
    const res = await dryRun(text);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      dryRun: true,
      counts: { create: 0, update: 0, unchanged: 3 },
      errors: [],
      warnings: [],
    });
  });

  it('round-trips a shift that starts in the second 02:30 of the fall-back night', async () => {
    // Berlin 2026-10-25: 02:30 occurs at 00:30Z (+02:00) and again at 01:30Z (+01:00).
    const s = await shift({
      startAt: '2026-10-25T01:30:00Z',
      endAt: '2026-10-25T05:00:00Z',
      externalId: 'DST-1',
    });
    try {
      const text = await exportText('2026-10-25', '2026-10-25');
      expect(rows(text)).toEqual([
        expect.objectContaining({
          external_id: 'DST-1',
          date: '2026-10-25',
          start: '02:30',
          end: '06:00',
        }),
      ]);
      const res = await dryRun(text);
      expect(res.body).toEqual({
        dryRun: true,
        counts: { create: 0, update: 0, unchanged: 1 },
        errors: [],
        warnings: [],
      });
    } finally {
      await ctx.prisma.shift.delete({ where: { id: s.id } });
    }
  });
});
