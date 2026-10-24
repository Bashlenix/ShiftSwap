import type { INestApplication } from '@nestjs/common';
import { readCsv } from '../src/imports/csv-reader';
import type { Db } from '../src/imports/member-import.planner';
import { ShiftImportPlanner } from '../src/imports/shift-import.planner';
import { SHIFT_CSV_COLUMNS } from '@shiftswap/shared';
import type { OrgContext } from '../src/tenancy/org-context.decorator';
import { api, createTestApp, makeMember, makeOrg, type TestCtx } from './helpers/test-app';

const HEADER = 'external_id,date,start,end,required_skills,assignee_external_id,location,notes';
const err = (row: number, column: string | null, code: string) => ({
  row,
  column,
  code,
  message: expect.any(String),
});

describe('shift CSV import: dry run (SDD §22)', () => {
  let ctx: TestCtx;
  let app: INestApplication;
  let orgId: string;
  let otherOrgId: string;
  let manager: { membershipId: string; cookie?: string };
  let employee: { membershipId: string; cookie?: string };
  let annaId: string;
  let benId: string;
  let kitchenId: string;
  /** S-1: Anna, 2027-01-11 08:00–16:00 Berlin, Kitchen, location Main. */
  let s1Id: string;
  /** No external id: Ben, 2027-01-12 08:00–16:00 Berlin. */
  let s2Id: string;
  let foreignShiftId: string;
  let foreignMemberId: string;
  let n = 0;
  // A distinct client IP per request keeps the per-IP throttle out of unrelated tests.
  const ip = () => `10.4.${Math.floor(n / 250)}.${n++ % 250}`;
  const csv = (...lines: string[]) => [HEADER, ...lines].join('\n') + '\n';
  const post = (cookie: string | undefined, body: string, query = '', xff = ip()) =>
    api(app, cookie)
      .post(`/api/v1/orgs/${orgId}/imports/shifts${query}`)
      .set('Content-Type', 'text/csv')
      .set('X-Forwarded-For', xff)
      .send(body);
  const shiftCount = () => ctx.prisma.shift.count({ where: { organizationId: orgId } });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    ({ orgId } = await makeOrg(ctx.prisma)); // Europe/Berlin
    ({ orgId: otherOrgId } = await makeOrg(ctx.prisma));
    manager = await makeMember(ctx, orgId, { accessLevel: 'MANAGER', skillNames: ['Kitchen'] });
    employee = await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE' });
    await ctx.prisma.skill.create({ data: { organizationId: orgId, name: 'Bar' } });
    kitchenId = (
      await ctx.prisma.skill.findFirstOrThrow({ where: { organizationId: orgId, name: 'Kitchen' } })
    ).id;
    const member = (displayName: string, externalId: string | null, status = 'ACTIVE' as const) =>
      ctx.prisma.membership.create({
        data: { organizationId: orgId, displayName, accessLevel: 'EMPLOYEE', externalId, status },
      });
    annaId = (await member('Anna', 'A-1')).id;
    benId = (await member('Ben', null)).id;
    await ctx.prisma.membership.create({
      data: {
        organizationId: orgId,
        displayName: 'Dora',
        accessLevel: 'EMPLOYEE',
        externalId: 'D-1',
        status: 'DEACTIVATED',
      },
    });
    const s1 = await ctx.prisma.shift.create({
      data: {
        organizationId: orgId,
        externalId: 'S-1',
        assignedMembershipId: annaId,
        startAt: new Date('2027-01-11T07:00:00Z'),
        endAt: new Date('2027-01-11T15:00:00Z'),
        location: 'Main',
        skills: { create: [{ skillId: kitchenId }] },
      },
    });
    s1Id = s1.id;
    s2Id = (
      await ctx.prisma.shift.create({
        data: {
          organizationId: orgId,
          assignedMembershipId: benId,
          startAt: new Date('2027-01-12T07:00:00Z'),
          endAt: new Date('2027-01-12T15:00:00Z'),
        },
      })
    ).id;
    // Unassigned 2027-01-13 10:00–14:00 (POSSIBLE_DUPLICATE target).
    await ctx.prisma.shift.create({
      data: {
        organizationId: orgId,
        startAt: new Date('2027-01-13T09:00:00Z'),
        endAt: new Date('2027-01-13T13:00:00Z'),
      },
    });
    // Overnight 2027-01-14 22:00 → 01-15 06:00, for unchanged detection.
    await ctx.prisma.shift.create({
      data: {
        organizationId: orgId,
        externalId: 'N-1',
        assignedMembershipId: annaId,
        startAt: new Date('2027-01-14T21:00:00Z'),
        endAt: new Date('2027-01-15T05:00:00Z'),
      },
    });
    await ctx.prisma.shift.create({
      data: {
        organizationId: orgId,
        externalId: 'DEL-1',
        startAt: new Date('2027-01-16T07:00:00Z'),
        endAt: new Date('2027-01-16T15:00:00Z'),
        deletedAt: new Date(),
      },
    });
    // A deleted shift never counts for overlap: Anna 2027-01-17 08:00–16:00.
    await ctx.prisma.shift.create({
      data: {
        organizationId: orgId,
        assignedMembershipId: annaId,
        startAt: new Date('2027-01-17T07:00:00Z'),
        endAt: new Date('2027-01-17T15:00:00Z'),
        deletedAt: new Date(),
      },
    });
    const foreign = await makeMember(ctx, otherOrgId, { accessLevel: 'EMPLOYEE' });
    foreignMemberId = foreign.membershipId;
    foreignShiftId = (
      await ctx.prisma.shift.create({
        data: {
          organizationId: otherOrgId,
          externalId: 'S-1',
          assignedMembershipId: foreignMemberId,
          startAt: new Date('2027-01-20T07:00:00Z'),
          endAt: new Date('2027-01-20T15:00:00Z'),
        },
      })
    ).id;
  });
  afterAll(async () => {
    await app?.close();
  });

  it('counts creates, updates and unchanged rows and writes nothing', async () => {
    const before = await shiftCount();
    const res = await post(
      manager.cookie,
      csv(
        'NEW-1,2027-01-20,18:00,23:00,kitchen;BAR,A-1,Main,',
        ',2027-01-21,09:00,12:00,,,,',
        'S-1,2027-01-11,08:00,16:00,Kitchen,A-1,Main,new notes',
        `shiftswap:${s2Id},2027-01-12,08:00,16:00,,shiftswap:${benId},,`,
        'N-1,2027-01-14,22:00,06:00,,A-1,,',
      ),
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      dryRun: true,
      counts: { create: 2, update: 1, unchanged: 2 },
      errors: [],
      warnings: [],
    });
    expect(await shiftCount()).toBe(before);
  });

  it('counts a changed row as an update for each replaced field', async () => {
    const res = await post(
      manager.cookie,
      csv(
        `shiftswap:${s2Id},2027-01-12,08:00,16:00,Bar,shiftswap:${benId},,`, // skills
      ),
    );
    expect(res.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });
    for (const row of [
      'S-1,2027-01-11,08:00,16:30,Kitchen,A-1,Main,', // end
      'S-1,2027-01-11,08:00,16:00,Kitchen,,Main,', // unassigned
      'S-1,2027-01-11,08:00,16:00,Kitchen,A-1,,', // location cleared
    ]) {
      const r = await post(manager.cookie, csv(row));
      expect(r.body).toMatchObject({ counts: { create: 0, update: 1, unchanged: 0 }, errors: [] });
    }
  });

  it('updates the shift a shiftswap:<id> reference points at', async () => {
    const res = await post(
      manager.cookie,
      csv(`shiftswap:${s2Id.toUpperCase()},2027-01-12,08:00,16:00,,shiftswap:${benId},Annex,`),
    );
    expect(res.body).toEqual({
      dryRun: true,
      counts: { create: 0, update: 1, unchanged: 0 },
      errors: [],
      warnings: [],
    });
    const plan = await app
      .get(ShiftImportPlanner)
      .plan(
        ctx.prisma as unknown as Db,
        orgCtx(),
        readCsv(csv(`shiftswap:${s2Id},2027-01-12,08:00,16:00,,,Annex,`), SHIFT_CSV_COLUMNS).rows,
        ';',
      );
    expect(plan.ops).toEqual([
      {
        kind: 'update',
        line: 2,
        shiftId: s2Id,
        data: {
          startAt: new Date('2027-01-12T07:00:00Z'),
          endAt: new Date('2027-01-12T15:00:00Z'),
          skillIds: [],
          assignedMembershipId: null,
          location: 'Annex',
          notes: null,
          externalId: null,
        },
        before: {
          startAt: new Date('2027-01-12T07:00:00Z'),
          endAt: new Date('2027-01-12T15:00:00Z'),
          skillIds: [],
          assignedMembershipId: benId,
          location: null,
          notes: null,
          version: 1,
        },
      },
    ]);
  });

  const orgCtx = (): OrgContext =>
    ({
      orgId,
      membershipId: manager.membershipId,
      accessLevel: 'MANAGER',
      timezone: 'Europe/Berlin',
    }) as OrgContext;

  it('reports each shift rule with its code and column', async () => {
    const res = await post(
      manager.cookie,
      csv(
        ',,08:00,12:00,,,,', // 2
        ',2027-02-01,,12:00,,,,', // 3
        ',2027-02-01,08:00,,,,,', // 4
        ',01.02.2027,08:00,12:00,,,,', // 5
        ',2027-02-01,7:5,12:00,,,,', // 6
        ',2027-02-01,08:00,24:00,,,,', // 7
        ',2027-03-28,02:30,08:00,,,,', // 8
        ',2027-02-01,06:00,23:00,,,,', // 9
        ',2027-02-01,08:00,12:00,Kitchen;Juggling,,,', // 10
        ',2027-02-01,08:00,12:00,,NOPE,,', // 11
        ',2027-02-01,08:00,12:00,,D-1,,', // 12
        `,2027-02-01,08:00,12:00,,,${'x'.repeat(121)},`, // 13
        `,2027-02-01,08:00,12:00,,,,${'x'.repeat(501)}`, // 14
        'DEL-1,2027-01-16,08:00,16:00,,,,', // 15
        'shiftswap:not-a-uuid,2027-02-01,08:00,12:00,,,,', // 16
        'X-9,2027-02-02,08:00,12:00,,,,', // 17
        'X-9,2027-02-03,08:00,12:00,,,,', // 18
        ',2027-02-01,08:00,12:00,,shiftswap:nope,,', // 19
      ),
    );
    expect(res.status).toBe(200);
    expect(res.body.errors).toEqual([
      err(2, 'date', 'REQUIRED'),
      err(3, 'start', 'REQUIRED'),
      err(4, 'end', 'REQUIRED'),
      err(5, 'date', 'INVALID_FORMAT'),
      err(6, 'start', 'INVALID_FORMAT'),
      err(7, 'end', 'INVALID_FORMAT'),
      err(8, 'start', 'INVALID_TIME'),
      err(9, 'end', 'SHIFT_TOO_LONG'),
      err(10, 'required_skills', 'UNKNOWN_SKILL'),
      err(11, 'assignee_external_id', 'UNKNOWN_ASSIGNEE'),
      err(12, 'assignee_external_id', 'ASSIGNEE_DEACTIVATED'),
      err(13, 'location', 'TOO_LONG'),
      err(14, 'notes', 'TOO_LONG'),
      err(15, null, 'SHIFT_DELETED'),
      err(16, 'external_id', 'INVALID_FORMAT'),
      err(18, 'external_id', 'DUPLICATE_IN_FILE'),
      err(19, 'assignee_external_id', 'UNKNOWN_ASSIGNEE'),
    ]);
    expect(res.body.counts).toEqual({ create: 1, update: 0, unchanged: 0 });
  });

  it('accepts exactly 16 h and an overnight shift across the DST changes', async () => {
    const res = await post(
      manager.cookie,
      csv(
        ',2027-02-01,06:00,22:00,,,,',
        ',2026-10-24,22:00,06:00,,,,',
        ',2027-03-27,22:00,06:00,,,,',
      ),
    );
    expect(res.body).toMatchObject({ counts: { create: 3 }, errors: [] });
  });

  it('flags overlapping file rows of the same assignee (half-open intervals)', async () => {
    const res = await post(
      manager.cookie,
      csv(
        ',2027-02-10,08:00,16:00,,A-1,,', // 2
        ',2027-02-10,15:00,20:00,,A-1,,', // 3 overlaps 2
        ',2027-02-10,20:00,23:00,,A-1,,', // 4 touches 3: fine
        ',2027-02-10,15:00,20:00,,,,', // 5 unassigned: fine
        `,2027-02-10,15:00,20:00,,shiftswap:${benId},,`, // 6 other assignee: fine
        ',2027-02-10,22:00,06:00,,A-1,,', // 7 overlaps 4
      ),
    );
    expect(res.body.errors).toEqual([err(3, null, 'OVERLAP'), err(7, null, 'OVERLAP')]);
  });

  it('flags a row overlapping an existing non-deleted shift of the assignee', async () => {
    const res = await post(
      manager.cookie,
      csv(
        ',2027-01-11,15:00,15:30,,A-1,,', // overlaps S-1 (ends 16:00)
        ',2027-01-11,16:00,18:00,,shiftswap:' + annaId + ',,', // touches S-1: fine
        ',2027-01-15,05:00,07:00,,A-1,,', // overlaps N-1 (overnight, ends 06:00)
        ',2027-01-17,08:00,16:00,,A-1,,', // only a deleted shift there: fine
        ',2027-01-11,08:00,16:00,,,,', // unassigned: fine
      ),
    );
    expect(res.body.errors).toEqual([err(2, null, 'OVERLAP'), err(4, null, 'OVERLAP')]);
  });

  it('does not compare an updated shift with its own old time, and frees the old slot', async () => {
    const res = await post(
      manager.cookie,
      csv(
        `shiftswap:${s1Id},2027-01-11,09:00,17:00,Kitchen,A-1,Main,`, // overlaps its own old slot only
      ),
    );
    expect(res.body).toMatchObject({ counts: { update: 1 }, errors: [] });

    const moved = await post(
      manager.cookie,
      csv(
        'S-1,2027-01-22,08:00,16:00,Kitchen,A-1,Main,', // S-1 moves away
        ',2027-01-11,08:00,16:00,,A-1,,', // a new shift takes its old slot
      ),
    );
    expect(moved.body).toEqual({
      dryRun: true,
      counts: { create: 1, update: 1, unchanged: 0 },
      errors: [],
      warnings: [],
    });

    // Moving Ben's shift onto Anna's existing S-1 slot does overlap.
    const clash = await post(
      manager.cookie,
      csv(`shiftswap:${s2Id},2027-01-11,10:00,12:00,,A-1,,`),
    );
    expect(clash.body.errors).toEqual([err(2, null, 'OVERLAP')]);
  });

  it("never matches or reveals another organization's shift or member", async () => {
    const res = await post(
      manager.cookie,
      csv(
        `shiftswap:${foreignShiftId},2027-02-20,08:00,12:00,,,,`,
        `,2027-02-21,08:00,12:00,,shiftswap:${foreignMemberId},,`,
        // Same external id and time as the foreign org's S-1 / assignee: it is this org's S-1.
        'S-1,2027-01-20,08:00,16:00,Kitchen,A-1,Main,',
      ),
    );
    expect(res.body.errors).toEqual([
      err(2, 'external_id', 'INVALID_FORMAT'),
      err(3, 'assignee_external_id', 'UNKNOWN_ASSIGNEE'),
    ]);
    expect(res.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });
    expect(JSON.stringify(res.body)).not.toContain(foreignMemberId);
    const foreign = await ctx.prisma.shift.findUniqueOrThrow({ where: { id: foreignShiftId } });
    expect(foreign.version).toBe(1);
  });

  it('gives only the error, never POSSIBLE_DUPLICATE, for a duplicate row with an error', async () => {
    const res = await post(
      manager.cookie,
      csv(
        ',2027-01-11,08:00,16:00,,A-1,,', // equals S-1 (assigned): overlaps it
        ',2027-01-13,10:00,14:00,Juggling,,,', // equals the unassigned shift, unknown skill
      ),
    );
    expect(res.body).toEqual({
      dryRun: true,
      counts: { create: 0, update: 0, unchanged: 0 },
      errors: [err(2, null, 'OVERLAP'), err(3, 'required_skills', 'UNKNOWN_SKILL')],
      warnings: [],
    });
  });

  it('warns POSSIBLE_DUPLICATE for a new row equal to an existing shift', async () => {
    const res = await post(
      manager.cookie,
      csv(
        ',2027-01-13,10:00,14:00,,,,', // equals the unassigned shift
        'NEW-2,2027-01-13,10:00,14:00,,,,', // has an external id: no warning
        ',2027-01-13,10:00,15:00,,,,', // different end: no warning
      ),
    );
    expect(res.body).toEqual({
      dryRun: true,
      counts: { create: 3, update: 0, unchanged: 0 },
      errors: [],
      warnings: [{ row: 2, code: 'POSSIBLE_DUPLICATE', message: expect.any(String) }],
    });
  });

  it('reads a German Excel file (; separator, | skills)', async () => {
    const body =
      '﻿' +
      HEADER.replaceAll(',', ';') +
      '\nS-1;2027-01-11;08:00;16:00;Kitchen;A-1;Main;\n;2027-02-25;08:00;12:00;Kitchen|Bar;;"a;b";\n';
    const res = await post(manager.cookie, body);
    expect(res.body).toEqual({
      dryRun: true,
      counts: { create: 1, update: 0, unchanged: 1 },
      errors: [],
      warnings: [],
    });
  });

  it('reports file errors from the reader', async () => {
    const res = await post(manager.cookie, 'external_id,date,start\n,2027-01-01,08:00\n');
    expect(res.status).toBe(200);
    expect(res.body.errors.map((e: { code: string }) => e.code)).toEqual([
      'MISSING_COLUMN',
      'MISSING_COLUMN',
      'MISSING_COLUMN',
      'MISSING_COLUMN',
      'MISSING_COLUMN',
    ]);
  });

  it('keeps apply unavailable: 422 with errors, 400 without', async () => {
    const before = await shiftCount();
    const bad = await post(manager.cookie, csv(',2027-02-01,7:5,12:00,,,,'), '?dryRun=false');
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('IMPORT_INVALID');
    expect(bad.body.error.details.rows).toEqual([err(2, 'start', 'INVALID_FORMAT')]);
    const good = await post(manager.cookie, csv(',2027-02-01,07:00,12:00,,,,'), '?dryRun=false');
    expect(good.status).toBe(400);
    expect(good.body.error.code).toBe('VALIDATION_FAILED');
    expect(await shiftCount()).toBe(before);
  });

  it('rejects a bad dryRun value, an EMPLOYEE and a JSON body', async () => {
    expect((await post(manager.cookie, csv(), '?dryRun=1')).status).toBe(400);
    expect((await post(employee.cookie, csv())).status).toBe(403);
    const json = await api(app, manager.cookie)
      .post(`/api/v1/orgs/${orgId}/imports/shifts`)
      .set('X-Forwarded-For', ip())
      .send({ rows: [] });
    expect(json.status).toBe(400);
    expect(json.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('maps a body over 1 MB to 422 IMPORT_INVALID / FILE_TOO_LARGE', async () => {
    const big = csv(
      ...Array.from({ length: 30_000 }, () => `,2027-02-01,08:00,12:00,,,,${'x'.repeat(20)}`),
    );
    expect(Buffer.byteLength(big)).toBeGreaterThan(1_048_576);
    const res = await post(manager.cookie, big);
    expect(res.status).toBe(422);
    expect(res.body.error.details).toEqual({
      rows: [{ row: 0, column: null, code: 'FILE_TOO_LARGE', message: expect.any(String) }],
    });
  });

  it('is throttled to 10 requests per 60 s per client IP (429 on the 11th)', async () => {
    const fixed = '10.98.0.1';
    for (let i = 0; i < 10; i++) {
      expect((await post(manager.cookie, csv(), '', fixed)).status).toBe(200);
    }
    const limited = await post(manager.cookie, csv(), '', fixed);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
  });

  it('reads the database in a fixed number of queries, whatever the row count', async () => {
    const queries = (db: Db) => {
      let count = 0;
      const wrap = (model: object) =>
        new Proxy(model, {
          get: (t, k) => {
            const v = (t as Record<string | symbol, unknown>)[k];
            return typeof v === 'function'
              ? (...a: unknown[]) => {
                  count++;
                  return (v as (...x: unknown[]) => unknown).apply(t, a);
                }
              : v;
          },
        });
      const proxied = new Proxy(db, {
        get: (t, k) => {
          const v = (t as unknown as Record<string | symbol, unknown>)[k];
          return v && typeof v === 'object' ? wrap(v) : v;
        },
      });
      return { db: proxied, count: () => count };
    };
    const rows = (k: number) =>
      readCsv(
        csv(
          ...Array.from(
            { length: k },
            (_, i) =>
              `${i % 3 ? `E-${i}` : ''},2027-0${1 + (i % 9)}-${String(1 + (i % 28)).padStart(2, '0')},${String(8 + (i % 8)).padStart(2, '0')}:00,23:00,Kitchen,${i % 2 ? 'A-1' : `shiftswap:${benId}`},,`,
          ),
        ),
        SHIFT_CSV_COLUMNS,
      ).rows;
    const planner = app.get(ShiftImportPlanner);
    const small = queries(ctx.prisma as unknown as Db);
    await planner.plan(small.db, orgCtx(), rows(2), ';');
    const large = queries(ctx.prisma as unknown as Db);
    await planner.plan(large.db, orgCtx(), rows(300), ';');
    expect(large.count()).toBe(small.count());
    expect(large.count()).toBeLessThanOrEqual(6);
  });
});
