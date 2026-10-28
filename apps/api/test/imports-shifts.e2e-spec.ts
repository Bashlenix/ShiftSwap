import type { INestApplication } from '@nestjs/common';
import { createApp } from '../src/app.factory';
import { IMPORT_TX_TIMEOUT_MS } from '../src/imports/apply-retry';
import { readCsv } from '../src/imports/csv-reader';
import type { Db } from '../src/imports/member-import.planner';
import { ShiftImportApplier } from '../src/imports/shift-import.applier';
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

  it('counts a changed row as an update for each replaced field and writes nothing', async () => {
    const stored = () => ctx.prisma.shift.findUniqueOrThrow({ where: { id: s2Id } });
    const before = await stored();
    const res = await post(
      manager.cookie,
      csv(
        `shiftswap:${s2Id},2027-01-12,08:00,16:00,Bar,shiftswap:${benId},,`, // skills
      ),
    );
    expect(res.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });
    const after = await stored();
    expect(after.version).toBe(before.version);
    expect(after.updatedAt).toEqual(before.updatedAt);
    for (const row of [
      'S-1,2027-01-11,08:00,16:30,Kitchen,A-1,Main,', // end
      'S-1,2027-01-11,08:00,16:00,Kitchen,,Main,', // unassigned
      'S-1,2027-01-11,08:00,16:00,Kitchen,A-1,,', // location cleared
    ]) {
      const r = await post(manager.cookie, csv(row));
      expect(r.body).toMatchObject({ counts: { create: 0, update: 1, unchanged: 0 }, errors: [] });
    }
  });

  it("unescapes the export's ' guard: a stored -late / =x note re-imports as unchanged", async () => {
    const make = (externalId: string, day: string, notes: string) =>
      ctx.prisma.shift.create({
        data: {
          organizationId: orgId,
          externalId,
          startAt: new Date(`${day}T08:00:00Z`),
          endAt: new Date(`${day}T12:00:00Z`),
          notes,
        },
      });
    const a = await make('U-1', '2027-03-02', '-late');
    const b = await make('U-2', '2027-03-03', "'=x");
    try {
      const res = await post(
        manager.cookie,
        csv("U-1,2027-03-02,09:00,13:00,,,,'-late", "U-2,2027-03-03,09:00,13:00,,,,''=x"),
      );
      expect(res.body).toEqual({
        dryRun: true,
        counts: { create: 0, update: 0, unchanged: 2 },
        errors: [],
        warnings: [],
      });
    } finally {
      await ctx.prisma.shift.deleteMany({ where: { id: { in: [a.id, b.id] } } });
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

  it('keeps a deactivated holder on a past shift, like a manual edit', async () => {
    const dora = await ctx.prisma.membership.findFirstOrThrow({
      where: { organizationId: orgId, externalId: 'D-1' },
    });
    // 2026-01-05 08:00–16:00 Berlin: in the past, held by Dora (now deactivated).
    await ctx.prisma.shift.create({
      data: {
        organizationId: orgId,
        externalId: 'PD-1',
        assignedMembershipId: dora.id,
        startAt: new Date('2026-01-05T07:00:00Z'),
        endAt: new Date('2026-01-05T15:00:00Z'),
      },
    });
    await ctx.prisma.shift.create({
      data: {
        organizationId: orgId,
        externalId: 'PD-2',
        assignedMembershipId: dora.id,
        startAt: new Date('2026-01-06T07:00:00Z'),
        endAt: new Date('2026-01-06T15:00:00Z'),
      },
    });
    await ctx.prisma.shift.create({
      data: {
        organizationId: orgId,
        externalId: 'PD-3',
        assignedMembershipId: annaId,
        startAt: new Date('2026-01-07T07:00:00Z'),
        endAt: new Date('2026-01-07T15:00:00Z'),
      },
    });
    const same = await post(
      manager.cookie,
      csv(
        'PD-1,2026-01-05,08:00,16:00,,D-1,,', // 2 export-style row: unchanged
        'PD-2,2026-01-06,08:00,15:00,,D-1,,Left early', // 3 same holder, edited: update
      ),
    );
    expect(same.body).toMatchObject({
      counts: { create: 0, update: 1, unchanged: 1 },
      errors: [],
    });
    const changed = await post(
      manager.cookie,
      csv(
        'PD-1,2027-01-05,08:00,16:00,,D-1,,', // 2 moved into the future
        'PD-3,2026-01-07,08:00,16:00,,D-1,,', // 3 past, but the holder changes
        ',2026-01-08,08:00,16:00,,D-1,,', // 4 new shift
      ),
    );
    expect(changed.body.errors).toEqual([
      err(2, 'assignee_external_id', 'ASSIGNEE_DEACTIVATED'),
      err(3, 'assignee_external_id', 'ASSIGNEE_DEACTIVATED'),
      err(4, 'assignee_external_id', 'ASSIGNEE_DEACTIVATED'),
    ]);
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

  it('counts only rows without errors as updated: a failing row does not free the old slot', async () => {
    const res = await post(
      manager.cookie,
      csv(
        'S-1,2027-01-23,08:00,16:00,NoSuchSkill,A-1,Main,', // fails: S-1 stays where it is
        ',2027-01-11,08:00,16:00,,A-1,,', // takes S-1's slot, which is still taken
      ),
    );
    expect(res.body.errors).toEqual([
      err(2, 'required_skills', 'UNKNOWN_SKILL'),
      err(3, null, 'OVERLAP'),
    ]);
  });

  it('re-imports a stored second-hour start that lasts exactly 16 h cleanly (SHIFT_TOO_LONG after the re-resolve)', async () => {
    // Berlin falls back on 2026-10-25: 02:30 happens at 00:30Z and again at 01:30Z.
    await ctx.prisma.shift.create({
      data: {
        organizationId: orgId,
        externalId: 'S-DST',
        startAt: new Date('2026-10-25T01:30:00Z'),
        endAt: new Date('2026-10-25T17:30:00Z'),
      },
    });
    const res = await post(manager.cookie, csv('S-DST,2026-10-25,02:30,18:30,,,,'));
    expect(res.body).toMatchObject({ counts: { create: 0, update: 0, unchanged: 1 }, errors: [] });
    // A new row has no stored time to prefer: the first 02:30 makes it 17 h.
    const fresh = await post(manager.cookie, csv(',2026-10-25,02:30,18:30,,,,'));
    expect(fresh.body.errors).toEqual([err(2, 'end', 'SHIFT_TOO_LONG')]);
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
    expect(JSON.stringify(res.body)).not.toContain(foreignShiftId);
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

  it('apply with a row error returns 422 IMPORT_INVALID and writes nothing', async () => {
    const before = await shiftCount();
    const bad = await post(manager.cookie, csv(',2027-02-01,7:5,12:00,,,,'), '?dryRun=false');
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('IMPORT_INVALID');
    expect(bad.body.error.details.rows).toEqual([err(2, 'start', 'INVALID_FORMAT')]);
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

describe('shift CSV import: apply (SDD §22)', () => {
  let ctx: TestCtx;
  let app: INestApplication;
  let orgId: string;
  let manager: { membershipId: string; cookie?: string };
  let annaId: string;
  let benId: string;
  let caraId: string;
  let kitchenId: string;
  let barId: string;
  let n = 0;
  const ip = () => `10.5.${Math.floor(n / 250)}.${n++ % 250}`;
  const csv = (...lines: string[]) => [HEADER, ...lines].join('\n') + '\n';
  const post = (body: string, query: string) =>
    api(app, manager.cookie)
      .post(`/api/v1/orgs/${orgId}/imports/shifts${query}`)
      .set('Content-Type', 'text/csv')
      .set('X-Forwarded-For', ip())
      .send(body);
  const apply = (body: string) => post(body, '?dryRun=false');
  const byExt = (externalId: string) =>
    ctx.prisma.shift.findUniqueOrThrow({
      where: { organizationId_externalId: { organizationId: orgId, externalId } },
      include: { skills: { select: { skillId: true } } },
    });
  const skillIdsOf = (s: { skills: { skillId: string }[] }) =>
    s.skills.map((x) => x.skillId).sort();
  const counts = async () => ({
    shifts: await ctx.prisma.shift.count({ where: { organizationId: orgId } }),
    shiftSkills: await ctx.prisma.shiftSkill.count({ where: { shift: { organizationId: orgId } } }),
    audits: await ctx.prisma.auditLog.count({ where: { organizationId: orgId } }),
  });
  /** A stored shift; times are UTC instants (Berlin is UTC+1 in winter, +2 in summer). */
  const shift = (externalId: string, startAt: string, endAt: string, assignee: string | null) =>
    ctx.prisma.shift.create({
      data: {
        organizationId: orgId,
        externalId,
        assignedMembershipId: assignee,
        startAt: new Date(startAt),
        endAt: new Date(endAt),
      },
    });
  const openGiveAway = (shiftId: string, ownerId: string) =>
    ctx.prisma.offer.create({
      data: {
        organizationId: orgId,
        shiftId,
        kind: 'GIVE_AWAY',
        originalOwnerMembershipId: ownerId,
        createdByMembershipId: ownerId,
        expiresAt: new Date('2027-01-01T00:00:00Z'),
      },
    });
  /**
   * Runs `fn` right after the `call`-th planner call returns (1 = request level, 2 = first plan
   * inside the apply transaction, before any lock, 3 = the re-plan under the locks).
   */
  const afterPlanCall = (call: number, fn: () => Promise<unknown>) => {
    const planner = app.get(ShiftImportPlanner);
    const original = planner.plan.bind(planner);
    let calls = 0;
    return jest.spyOn(planner, 'plan').mockImplementation(async (...args) => {
      const plan = await original(...args);
      if (++calls === call) await fn();
      return plan;
    });
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    ({ orgId } = await makeOrg(ctx.prisma)); // Europe/Berlin, lead time 120 min
    manager = await makeMember(ctx, orgId, { accessLevel: 'MANAGER' });
    kitchenId = (
      await ctx.prisma.skill.create({ data: { organizationId: orgId, name: 'Kitchen' } })
    ).id;
    barId = (await ctx.prisma.skill.create({ data: { organizationId: orgId, name: 'Bar' } })).id;
    const member = (displayName: string, externalId: string) =>
      ctx.prisma.membership.create({
        data: { organizationId: orgId, displayName, accessLevel: 'EMPLOYEE', externalId },
      });
    annaId = (await member('Anna', 'A-1')).id;
    benId = (await member('Ben', 'B-1')).id;
    // The candidate has a login: notifications only go to members who can sign in.
    caraId = (await makeMember(ctx, orgId, { accessLevel: 'EMPLOYEE', name: 'Cara' })).membershipId;
  });
  afterAll(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  it('creates and updates shifts in one go, marked as CSV and audited', async () => {
    const u = await ctx.prisma.shift.create({
      data: {
        organizationId: orgId,
        externalId: 'U-1',
        assignedMembershipId: annaId,
        startAt: new Date('2027-03-01T07:00:00Z'),
        endAt: new Date('2027-03-01T15:00:00Z'),
        location: 'Old',
        skills: { create: [{ skillId: kitchenId }] },
      },
    });
    const before = await counts();
    const res = await apply(
      csv(
        'NEW-1,2027-03-02,08:00,16:00,Kitchen;Bar,A-1,Hall,Bring knife',
        ',2027-03-03,22:00,06:00,,,,',
        'U-1,2027-03-01,09:00,17:00,bar,B-1,,',
      ),
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      dryRun: false,
      counts: { create: 2, update: 1, unchanged: 0 },
      errors: [],
      warnings: [],
    });

    const created = await byExt('NEW-1');
    expect(created).toMatchObject({
      source: 'CSV',
      assignedMembershipId: annaId,
      startAt: new Date('2027-03-02T07:00:00Z'),
      endAt: new Date('2027-03-02T15:00:00Z'),
      location: 'Hall',
      notes: 'Bring knife',
      version: 1,
    });
    expect(skillIdsOf(created)).toEqual([kitchenId, barId].sort());
    const overnight = await ctx.prisma.shift.findFirstOrThrow({
      where: { organizationId: orgId, startAt: new Date('2027-03-03T21:00:00Z') },
    });
    expect(overnight).toMatchObject({
      source: 'CSV',
      externalId: null,
      assignedMembershipId: null,
      endAt: new Date('2027-03-04T05:00:00Z'),
      location: null,
      notes: null,
    });

    const updated = await byExt('U-1');
    expect(updated).toMatchObject({
      source: 'MANUAL',
      assignedMembershipId: benId,
      startAt: new Date('2027-03-01T08:00:00Z'),
      endAt: new Date('2027-03-01T16:00:00Z'),
      location: null,
      notes: null,
      version: 2,
    });
    expect(skillIdsOf(updated)).toEqual([barId]);

    expect(await counts()).toEqual({
      shifts: before.shifts + 2,
      shiftSkills: before.shiftSkills + 2, // +2 for NEW-1, U-1 swaps Kitchen for Bar
      audits: before.audits + 3,
    });
    const audits = await ctx.prisma.auditLog.findMany({
      where: { organizationId: orgId, entityId: { in: [created.id, overnight.id, u.id] } },
    });
    expect(audits).toHaveLength(3);
    for (const a of audits) {
      expect(a.actorMembershipId).toBe(manager.membershipId);
      expect(a.metadata).toEqual({ source: 'CSV' });
    }
    expect(audits.find((a) => a.entityId === created.id)).toMatchObject({
      action: 'shift.created',
      entityType: 'shift',
      after: {
        startAt: '2027-03-02T07:00:00.000Z',
        endAt: '2027-03-02T15:00:00.000Z',
        assignedMembershipId: annaId,
        requiredSkillIds: [kitchenId, barId].sort(),
      },
    });
    expect(audits.find((a) => a.entityId === u.id)).toMatchObject({
      action: 'shift.updated',
      before: {
        startAt: '2027-03-01T07:00:00.000Z',
        endAt: '2027-03-01T15:00:00.000Z',
        assignedMembershipId: annaId,
        requiredSkillIds: [kitchenId],
      },
      after: {
        startAt: '2027-03-01T08:00:00.000Z',
        endAt: '2027-03-01T16:00:00.000Z',
        assignedMembershipId: benId,
        requiredSkillIds: [barId],
      },
    });
  });

  it('reports everything as unchanged when the same file is applied again', async () => {
    await shift('RE-1', '2027-03-10T07:00:00Z', '2027-03-10T15:00:00Z', annaId);
    const file = csv(
      'RE-1,2027-03-10,10:00,14:00,Kitchen,A-1,Hall,',
      'RE-2,2027-03-11,08:00,12:00,Bar,,,Note',
    );
    const first = await apply(file);
    expect(first.status).toBe(200);
    expect(first.body.counts).toEqual({ create: 1, update: 1, unchanged: 0 });
    const before = await counts();
    const versions = [(await byExt('RE-1')).version, (await byExt('RE-2')).version];
    const again = await apply(file);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({
      dryRun: false,
      counts: { create: 0, update: 0, unchanged: 2 },
      errors: [],
      warnings: [],
    });
    expect(await counts()).toEqual(before);
    expect([(await byExt('RE-1')).version, (await byExt('RE-2')).version]).toEqual(versions);
  });

  it('writes nothing when one row is bad (422 IMPORT_INVALID)', async () => {
    await shift('BAD-U', '2027-03-20T07:00:00Z', '2027-03-20T15:00:00Z', null);
    const before = await counts();
    const res = await apply(
      csv(
        'BAD-1,2027-03-21,08:00,16:00,Kitchen,A-1,,',
        'BAD-U,2027-03-20,09:00,16:00,Bar,,,',
        'BAD-2,2027-03-22,08:00,16:00,Pastry,,,',
      ),
    );
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IMPORT_INVALID');
    expect(res.body.error.details.rows).toEqual([err(4, 'required_skills', 'UNKNOWN_SKILL')]);
    expect(await counts()).toEqual(before);
    expect((await byExt('BAD-U')).version).toBe(1);
  });

  it('a time change on a shift with an OPEN give-away invalidates PENDING acceptances (Review Focus 5)', async () => {
    const s = await shift('OF-1', '2027-04-01T06:00:00Z', '2027-04-01T14:00:00Z', annaId);
    const offer = await openGiveAway(s.id, annaId);
    const acc = await ctx.prisma.acceptance.create({
      data: { organizationId: orgId, offerId: offer.id, membershipId: caraId, status: 'PENDING' },
    });
    const res = await apply(csv('OF-1,2027-04-01,10:00,18:00,,A-1,,'));
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });

    expect(await ctx.prisma.acceptance.findUniqueOrThrow({ where: { id: acc.id } })).toMatchObject({
      status: 'INVALIDATED',
      invalidatedReason: { code: 'SHIFT_CHANGED' },
    });
    const notes = await ctx.prisma.notification.findMany({
      where: { organizationId: orgId, recipientMembershipId: caraId },
    });
    expect(notes.map((x) => x.type)).toEqual(['ACCEPTANCE_INVALIDATED']);
    // Pending in the email outbox; the interceptor dispatches it after the request (SDD §23).
    expect(notes[0].emailDispatchedAt).toBeNull();
    const after = await ctx.prisma.offer.findUniqueOrThrow({ where: { id: offer.id } });
    expect(after.status).toBe('OPEN');
    // New start 10:00 Berlin (08:00Z) minus the 120 min lead time.
    expect(after.expiresAt).toEqual(new Date('2027-04-01T06:00:00Z'));
    // The offer side-effect audit is marked as an import, like the shift audit.
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { organizationId: orgId, action: 'offer.shift_changed', entityId: offer.id },
    });
    expect(audit.metadata).toEqual({ invalidatedAcceptanceIds: [acc.id], source: 'CSV' });
  });

  it('a manual edit keeps its offer audit without a source key', async () => {
    const s = await shift('OF-M', '2027-04-02T06:00:00Z', '2027-04-02T14:00:00Z', annaId);
    const offer = await openGiveAway(s.id, annaId);
    const res = await api(app, manager.cookie)
      .patch(`/api/v1/orgs/${orgId}/shifts/${s.id}`)
      .send({ version: 1, startAt: '2027-04-02T08:00:00Z' });
    expect(res.status).toBe(200);
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { organizationId: orgId, action: 'offer.shift_changed', entityId: offer.id },
    });
    expect(audit.metadata).toEqual({ invalidatedAcceptanceIds: [] });
  });

  it('an assignee change cancels the OPEN offer with SHIFT_REASSIGNED', async () => {
    const s = await shift('RA-1', '2027-04-05T06:00:00Z', '2027-04-05T14:00:00Z', annaId);
    const offer = await openGiveAway(s.id, annaId);
    const res = await apply(csv('RA-1,2027-04-05,08:00,16:00,,B-1,,'));
    expect(res.status).toBe(200);
    expect(await ctx.prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'SHIFT_REASSIGNED',
    });
    expect((await byExt('RA-1')).assignedMembershipId).toBe(benId);
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { organizationId: orgId, action: 'offer.cancelled', entityId: offer.id },
    });
    expect(audit.metadata).toEqual({ notSelectedAcceptanceIds: [], source: 'CSV' });
  });

  it('a manual overlapping shift created after a clean dry run makes the apply fail with OVERLAP (Review Focus 1)', async () => {
    const file = csv('OV-1,2027-05-01,08:00,16:00,,A-1,,');
    const dry = await post(file, '?dryRun=true');
    expect(dry.body).toMatchObject({ counts: { create: 1 }, errors: [] });
    const manual = await api(app, manager.cookie).post(`/api/v1/orgs/${orgId}/shifts`).send({
      startAt: '2027-05-01T08:00:00Z',
      endAt: '2027-05-01T10:00:00Z',
      assignedMembershipId: annaId,
    });
    expect(manual.status).toBe(201);
    const before = await counts();
    const res = await apply(file);
    expect(res.status).toBe(422);
    expect(res.body.error.details.rows).toEqual([err(2, null, 'OVERLAP')]);
    expect(await counts()).toEqual(before);
  });

  it('re-plans under its locks: an overlap landing before the locks gives OVERLAP', async () => {
    const spy = afterPlanCall(2, () =>
      shift('OV-OUT', '2027-05-02T08:00:00Z', '2027-05-02T09:00:00Z', annaId),
    );
    try {
      const before = await counts();
      const res = await apply(csv('OV-2,2027-05-02,08:00,16:00,,A-1,,'));
      expect(res.status).toBe(422);
      expect(res.body.error.details.rows).toEqual([err(2, null, 'OVERLAP')]);
      expect(await counts()).toEqual({ ...before, shifts: before.shifts + 1 });
      expect(spy).toHaveBeenCalledTimes(3);
    } finally {
      spy.mockRestore();
    }
  });

  it('retries when the re-plan needs a lock it did not take (create became an update)', async () => {
    const spy = afterPlanCall(2, () =>
      shift('LC-1', '2027-05-03T06:00:00Z', '2027-05-03T07:00:00Z', null),
    );
    try {
      const res = await apply(csv('LC-1,2027-05-03,08:00,16:00,Bar,,,'));
      expect(res.status).toBe(200);
      expect(res.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });
      // Request plan + (plan, re-plan) of the failed attempt + (plan, re-plan) of the retry.
      expect(spy).toHaveBeenCalledTimes(5);
      const lc = await byExt('LC-1');
      expect(lc).toMatchObject({ startAt: new Date('2027-05-03T06:00:00Z'), source: 'MANUAL' });
      expect(lc.endAt).toEqual(new Date('2027-05-03T14:00:00Z'));
      expect(skillIdsOf(lc)).toEqual([barId]);
    } finally {
      spy.mockRestore();
    }
  });

  it('retries when another writer inserts the same new external_id after the re-plan', async () => {
    const spy = afterPlanCall(3, () =>
      shift('PK-1', '2027-05-04T06:00:00Z', '2027-05-04T07:00:00Z', null),
    );
    try {
      const res = await apply(csv('PK-1,2027-05-04,08:00,16:00,,,,'));
      expect(res.status).toBe(200);
      expect(res.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });
      expect(spy).toHaveBeenCalledTimes(5);
      expect((await byExt('PK-1')).endAt).toEqual(new Date('2027-05-04T14:00:00Z'));
    } finally {
      spy.mockRestore();
    }
  });

  it('retries when an OPEN offer appears between the offer lock and the shift lock', async () => {
    const s = await shift('OS-1', '2027-05-05T06:00:00Z', '2027-05-05T14:00:00Z', annaId);
    const applier = app.get(ShiftImportApplier);
    const target = applier as unknown as {
      lockOpenOffers: (...a: unknown[]) => Promise<string[]>;
    };
    const original = target.lockOpenOffers.bind(applier);
    let offerId: string | undefined;
    let calls = 0;
    const spy = jest.spyOn(target, 'lockOpenOffers').mockImplementation(async (...args) => {
      const locked = await original(...args);
      if (++calls === 1) offerId = (await openGiveAway(s.id, annaId)).id;
      return locked;
    });
    try {
      const res = await apply(csv('OS-1,2027-05-05,10:00,18:00,,A-1,,'));
      expect(res.status).toBe(200);
      expect(res.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });
      expect(spy).toHaveBeenCalledTimes(2);
      // The retry held the new offer and moved its expiry with the shift.
      const offer = await ctx.prisma.offer.findUniqueOrThrow({ where: { id: offerId! } });
      expect(offer.expiresAt).toEqual(new Date('2027-05-05T06:00:00Z'));
    } finally {
      spy.mockRestore();
    }
  });

  it('runs alongside a manual PATCH of the same shift without deadlock or lost update', async () => {
    for (let i = 0; i < 5; i++) {
      const ext = `CC-${i}`;
      const day = `2027-06-${String(i + 1).padStart(2, '0')}`;
      const s = await shift(ext, `${day}T06:00:00Z`, `${day}T14:00:00Z`, annaId);
      const [imp, patch] = await Promise.all([
        apply(csv(`${ext},${day},10:00,18:00,Kitchen,A-1,,`)),
        api(app, manager.cookie)
          .patch(`/api/v1/orgs/${orgId}/shifts/${s.id}`)
          .send({ version: 1, notes: 'manual' }),
      ]);
      expect([200, 409]).toContain(imp.status);
      expect([200, 409]).toContain(patch.status);
      if (imp.status === 409) expect(imp.body.error.code).toBe('VERSION_CONFLICT');
      if (patch.status === 409) expect(patch.body.error.code).toBe('VERSION_CONFLICT');
      const wins = [imp, patch].filter((r) => r.status === 200).length;
      expect(wins).toBeGreaterThanOrEqual(1);
      const final = await byExt(ext);
      expect(final.version).toBe(1 + wins);
      if (imp.status === 200) {
        // The import ran last (or alone): its values stand.
        expect(final.startAt).toEqual(new Date(`${day}T08:00:00Z`));
        expect(final.notes).toBeNull();
        expect(skillIdsOf(final)).toEqual([kitchenId]);
      } else {
        expect(final.notes).toBe('manual');
      }
    }
  }, 30_000);

  it('a PATCH that waits behind the shift lock of the apply gets VERSION_CONFLICT afterwards', async () => {
    const s = await shift('BL-1', '2027-06-10T06:00:00Z', '2027-06-10T14:00:00Z', annaId);
    let patch: Promise<{ status: number; body: { error?: { code: string } } }> | undefined;
    // After the re-plan under the locks: start the PATCH and wait until it blocks on a lock.
    const spy = afterPlanCall(3, async () => {
      patch = api(app, manager.cookie)
        .patch(`/api/v1/orgs/${orgId}/shifts/${s.id}`)
        .send({ version: 1, notes: 'manual' })
        .then((r) => r);
      const until = Date.now() + 5000;
      for (;;) {
        const [{ n: waiting }] = await ctx.prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE wait_event_type = 'Lock' AND datname = current_database()
             AND pid <> pg_backend_pid() AND query ILIKE '%shifts%'`;
        if (waiting > 0) break;
        if (Date.now() > until) throw new Error('PATCH never blocked');
        await new Promise((r) => setTimeout(r, 20));
      }
    });
    try {
      const imp = await apply(csv('BL-1,2027-06-10,10:00,18:00,,A-1,,'));
      expect(imp.status).toBe(200);
      const res = await patch!;
      expect(res.status).toBe(409);
      expect(res.body.error?.code).toBe('VERSION_CONFLICT');
      const final = await byExt('BL-1');
      expect(final).toMatchObject({ version: 2, notes: null });
      expect(final.startAt).toEqual(new Date('2027-06-10T08:00:00Z'));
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
    const planner = slowApp.get(ShiftImportPlanner);
    const original = planner.plan.bind(planner);
    let calls = 0;
    const spy = jest.spyOn(planner, 'plan').mockImplementation(async (...args) => {
      const plan = await original(...args);
      if (++calls === 2) await new Promise((r) => setTimeout(r, 800));
      return plan;
    });
    const apply = (body: string) =>
      api(slowApp, manager.cookie)
        .post(`/api/v1/orgs/${orgId}/imports/shifts?dryRun=false`)
        .set('Content-Type', 'text/csv')
        .set('X-Forwarded-For', ip())
        .send(body);
    try {
      const before = await counts();
      const res = await apply(csv('TO-1,2027-07-01,08:00,16:00,Kitchen,A-1,,'));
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
      expect(await counts()).toEqual(before);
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
      const res = await apply(csv('BUSY-1,2027-07-02,08:00,16:00,Kitchen,A-1,,'));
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

  it('applies a past shift whose holder was deactivated, keeping the holder', async () => {
    const gone = await ctx.prisma.membership.create({
      data: {
        organizationId: orgId,
        displayName: 'Gone',
        accessLevel: 'EMPLOYEE',
        externalId: 'G-1',
        status: 'DEACTIVATED',
      },
    });
    await shift('PAST-1', '2026-01-05T07:00:00Z', '2026-01-05T15:00:00Z', gone.id);
    const res = await apply(csv('PAST-1,2026-01-05,08:00,15:00,,G-1,,Left early'));
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ create: 0, update: 1, unchanged: 0 });
    expect(await byExt('PAST-1')).toMatchObject({
      assignedMembershipId: gone.id,
      endAt: new Date('2026-01-05T14:00:00Z'),
      notes: 'Left early',
    });
  });

  it('applies 1,000 update rows in under 20 s', async () => {
    const day = (i: number) =>
      new Date(Date.UTC(2029, 0, 1) + Math.floor(i / 10) * 86_400_000).toISOString().slice(0, 10);
    const hour = (i: number) => 6 + (i % 10);
    await ctx.prisma.shift.createMany({
      data: Array.from({ length: 1000 }, (_, i) => ({
        organizationId: orgId,
        externalId: `UPD-${String(i).padStart(4, '0')}`,
        // Berlin is UTC+1 in winter: hour(i):00 local is hour(i) - 1 UTC.
        startAt: new Date(`${day(i)}T${String(hour(i) - 1).padStart(2, '0')}:00:00Z`),
        endAt: new Date(`${day(i)}T${String(hour(i) - 1).padStart(2, '0')}:30:00Z`),
      })),
    });
    const rows = Array.from({ length: 1000 }, (_, i) => {
      const h = String(hour(i)).padStart(2, '0');
      return `UPD-${String(i).padStart(4, '0')},${day(i)},${h}:00,${h}:45,Kitchen,,Hall,`;
    });
    const started = Date.now();
    const res = await apply(csv(...rows));
    const ms = Date.now() - started;
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ create: 0, update: 1000, unchanged: 0 });
    console.log(`shift import apply: 1000 update rows in ${ms} ms`);
    expect(ms).toBeLessThan(20_000);
  }, 60_000);

  it('applies 1,000 new rows in under 20 s', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => {
      const day = new Date(Date.UTC(2028, 0, 1) + Math.floor(i / 10) * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const hour = String(6 + (i % 10)).padStart(2, '0');
      return `PERF-${String(i).padStart(4, '0')},${day},${hour}:00,${hour}:30,Kitchen,,Hall,`;
    });
    const started = Date.now();
    const res = await apply(csv(...rows));
    const ms = Date.now() - started;
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ create: 1000, update: 0, unchanged: 0 });
    console.log(`shift import apply: 1000 rows in ${ms} ms`);
    expect(ms).toBeLessThan(20_000);
  }, 60_000);
});
