import { Injectable } from '@nestjs/common';
import type { ImportCounts, ImportRowError, ImportWarning } from '@shiftswap/shared';
import type { OrgContext } from '../tenancy/org-context.decorator';
import { unescapeCell, type CsvRow } from './csv-reader';
import {
  isLocalDate,
  isLocalTime,
  localInstant,
  localRangeToInstants,
  MAX_SHIFT_MS,
  type LocalRangeError,
} from './local-time';
import type { Db } from './member-import.planner';

/** Resolved values of one valid row; an update replaces all of them except `externalId`. */
export interface ShiftData {
  startAt: Date;
  endAt: Date;
  /** Unique skill ids of this org, in file order. */
  skillIds: string[];
  /** null = unassigned. DEACTIVATED only when it keeps holding a shift that started already. */
  assignedMembershipId: string | null;
  /** null for an empty cell. */
  location: string | null;
  /** null for an empty cell. */
  notes: string | null;
  /** external_id to store on create; null for an empty cell or a `shiftswap:` reference. Update: always null. */
  externalId: string | null;
}

/** The stored shift as read by the planner, for `OfferLifecycle.onShiftChanged` and the audit. */
export interface ShiftSnapshot {
  startAt: Date;
  endAt: Date;
  /** Sorted. */
  skillIds: string[];
  assignedMembershipId: string | null;
  location: string | null;
  notes: string | null;
  version: number;
}

export type ShiftOp =
  | { kind: 'create'; line: number; data: ShiftData }
  | { kind: 'update'; line: number; shiftId: string; data: ShiftData; before: ShiftSnapshot }
  | { kind: 'unchanged'; line: number; shiftId: string };

export interface ShiftPlan {
  ops: ShiftOp[];
  errors: ImportRowError[];
  warnings: ImportWarning[];
  counts: ImportCounts;
}

const REF = /^shiftswap:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const DAY_MS = 24 * 3600_000;

type Parsed = {
  line: number;
  externalId: string;
  date: string;
  start: string;
  end: string;
  range: { startAt: Date; endAt: Date } | null;
  skillNames: string[];
  assignee: string;
  location: string | null;
  notes: string | null;
};

/** Column and message for a `localRangeToInstants` error. */
function rangeError(
  error: LocalRangeError,
  date: string,
  start: string,
  tz: string,
): { column: string; message: string } {
  switch (error) {
    case 'SHIFT_TOO_LONG':
      return { column: 'end', message: 'A shift can be at most 16 hours.' };
    case 'INVALID_FORMAT':
      if (!isLocalDate(date)) return { column: 'date', message: 'Use the date format YYYY-MM-DD.' };
      return {
        column: isLocalTime(start) ? 'end' : 'start',
        message: 'Use the time format HH:mm.',
      };
    case 'INVALID_TIME':
      return {
        column: localInstant(date, start, tz) ? 'end' : 'start',
        message: 'This local time does not exist (daylight saving time change).',
      };
  }
}

/**
 * Validates shift rows against the org (SDD §22) without writing. Times are org-local. Reads are
 * batched: skills, matched shifts, assignees and possible duplicates in one round, then the
 * assignees' existing shifts in [min start − 1 day, max end + 1 day] for the overlap check.
 * Re-run inside the apply transaction after the locks are taken.
 */
@Injectable()
export class ShiftImportPlanner {
  async plan(
    db: Db,
    org: OrgContext,
    rows: CsvRow[],
    listSeparator: ';' | '|',
  ): Promise<ShiftPlan> {
    const errors: ImportRowError[] = [];
    const warnings: ImportWarning[] = [];
    const badLines = new Set<number>();
    const err = (
      row: number,
      column: string | null,
      code: ImportRowError['code'],
      message: string,
    ) => {
      errors.push({ row, column, code, message });
      badLines.add(row);
    };

    // 1. Per-row format checks (no DB).
    const parsed: Parsed[] = [];
    for (const { line, values } of rows) {
      const cell = (c: string) => unescapeCell((values[c] ?? '').trim());
      const externalId = cell('external_id');
      if (externalId.startsWith('shiftswap:') && !REF.test(externalId)) {
        err(line, 'external_id', 'INVALID_FORMAT', 'Use shiftswap:<id> as exported.');
      }

      const [date, start, end] = [cell('date'), cell('start'), cell('end')];
      let range: Parsed['range'] = null;
      const missing = (['date', 'start', 'end'] as const).filter((c) => cell(c) === '');
      for (const c of missing) err(line, c, 'REQUIRED', `Enter the ${c}.`);
      if (missing.length === 0) {
        // The length is checked after the update re-resolve below, which may shorten it.
        const r = localRangeToInstants(date, start, end, org.timezone, undefined, {
          checkLength: false,
        });
        if ('error' in r) {
          const { column, message } = rangeError(r.error, date, start, org.timezone);
          err(line, column, r.error, message);
        } else {
          range = r;
        }
      }

      const skillNames = [
        ...new Map(
          cell('required_skills')
            .split(listSeparator)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => [s.toLowerCase(), s] as const),
        ).values(),
      ];

      const location = cell('location');
      if (location.length > 120) err(line, 'location', 'TOO_LONG', 'Use at most 120 characters.');
      const notes = cell('notes');
      if (notes.length > 500) err(line, 'notes', 'TOO_LONG', 'Use at most 500 characters.');

      parsed.push({
        line,
        externalId,
        date,
        start,
        end,
        range,
        skillNames,
        assignee: cell('assignee_external_id'),
        location: location || null,
        notes: notes || null,
      });
    }

    // 2. Batched reads, round 1.
    const refOf = (v: string) => REF.exec(v)?.[1].toLowerCase();
    const plain = (v: string) => v !== '' && !v.startsWith('shiftswap:');
    const uniq = <T>(xs: (T | undefined)[]) => [
      ...new Set(xs.filter((x): x is T => x !== undefined)),
    ];
    const shiftRefs = uniq(parsed.map((p) => refOf(p.externalId)));
    const shiftExts = uniq(parsed.map((p) => (plain(p.externalId) ? p.externalId : undefined)));
    const memberRefs = uniq(parsed.map((p) => refOf(p.assignee)));
    const memberExts = uniq(parsed.map((p) => (plain(p.assignee) ? p.assignee : undefined)));
    const skillNames = uniq(parsed.flatMap((p) => p.skillNames.map((s) => s.toLowerCase())));
    const newStarts = uniq(
      parsed.map((p) => (p.externalId === '' ? p.range?.startAt.getTime() : undefined)),
    ).map((t) => new Date(t));

    const [skills, targets, assignees, sameStart] = await Promise.all([
      skillNames.length
        ? db.skill.findMany({
            where: { organizationId: org.orgId, name: { in: skillNames, mode: 'insensitive' } },
            select: { id: true, name: true },
          })
        : [],
      shiftRefs.length || shiftExts.length
        ? db.shift.findMany({
            where: {
              organizationId: org.orgId,
              OR: [
                ...(shiftRefs.length ? [{ id: { in: shiftRefs } }] : []),
                ...(shiftExts.length ? [{ externalId: { in: shiftExts } }] : []),
              ],
            },
            include: { skills: { select: { skillId: true } } },
          })
        : [],
      memberRefs.length || memberExts.length
        ? db.membership.findMany({
            where: {
              organizationId: org.orgId,
              OR: [
                ...(memberRefs.length ? [{ id: { in: memberRefs } }] : []),
                ...(memberExts.length ? [{ externalId: { in: memberExts } }] : []),
              ],
            },
            select: { id: true, externalId: true, status: true },
          })
        : [],
      newStarts.length
        ? db.shift.findMany({
            where: { organizationId: org.orgId, deletedAt: null, startAt: { in: newStarts } },
            select: { id: true, startAt: true, endAt: true, assignedMembershipId: true },
          })
        : [],
    ]);

    const skillByName = new Map(skills.map((s) => [s.name.toLowerCase(), s.id]));
    const shiftById = new Map(targets.map((s) => [s.id, s]));
    const shiftByExt = new Map(targets.filter((s) => s.externalId).map((s) => [s.externalId!, s]));
    const memberById = new Map(assignees.map((m) => [m.id, m]));
    const memberByExt = new Map(
      assignees.filter((m) => m.externalId).map((m) => [m.externalId!, m]),
    );
    const dupKey = (startAt: Date, endAt: Date, assignee: string | null) =>
      `${startAt.getTime()}|${endAt.getTime()}|${assignee ?? ''}`;

    // 3. Row rules against the org and the rest of the file.
    type Resolved = {
      p: Parsed;
      target: (typeof targets)[number] | undefined;
      skillIds: string[];
      assigneeId: string | null;
    };
    const resolved: Resolved[] = [];
    const now = new Date();
    const seenKeys = new Set<string>();
    for (const p of parsed) {
      const { line } = p;
      const ref = refOf(p.externalId);
      const target = ref
        ? shiftById.get(ref)
        : plain(p.externalId)
          ? shiftByExt.get(p.externalId)
          : undefined;
      if (target && !target.deletedAt && p.range) {
        // An update keeps an ambiguous fall-back wall time at the stored offset.
        const kept = localRangeToInstants(p.date, p.start, p.end, org.timezone, target, {
          checkLength: false,
        });
        if (!('error' in kept)) p.range = kept;
      }
      if (p.range && p.range.endAt.getTime() - p.range.startAt.getTime() > MAX_SHIFT_MS) {
        const { column, message } = rangeError('SHIFT_TOO_LONG', p.date, p.start, org.timezone);
        err(line, column, 'SHIFT_TOO_LONG', message);
        p.range = null;
      }
      if (ref && !target) {
        err(line, 'external_id', 'INVALID_FORMAT', 'No shift of this organization has this id.');
      }
      const key = target ? `s:${target.id}` : plain(p.externalId) ? `x:${p.externalId}` : null;
      if (key && seenKeys.has(key)) {
        err(line, 'external_id', 'DUPLICATE_IN_FILE', 'This shift appears earlier in the file.');
      }
      if (key) seenKeys.add(key);
      if (target?.deletedAt) {
        err(line, null, 'SHIFT_DELETED', 'This shift was deleted.');
      }

      const unknown = p.skillNames.filter((s) => !skillByName.has(s.toLowerCase()));
      if (unknown.length) {
        err(line, 'required_skills', 'UNKNOWN_SKILL', `Unknown skill: ${unknown.join(', ')}.`);
      }
      const skillIds = p.skillNames
        .map((s) => skillByName.get(s.toLowerCase()))
        .filter((id): id is string => id !== undefined);

      let assigneeId: string | null = null;
      if (p.assignee !== '') {
        const aRef = refOf(p.assignee);
        const member = aRef
          ? memberById.get(aRef)
          : plain(p.assignee)
            ? memberByExt.get(p.assignee)
            : undefined;
        if (!member) {
          err(
            line,
            'assignee_external_id',
            'UNKNOWN_ASSIGNEE',
            'No member of this organization has this id.',
          );
        } else if (
          member.status === 'DEACTIVATED' &&
          // As in a manual edit: a past or in-progress shift keeps its (deactivated) holder;
          // a new holder, or a shift that (now) starts in the future, needs an active one.
          (member.id !== target?.assignedMembershipId || !p.range || p.range.startAt > now)
        ) {
          err(line, 'assignee_external_id', 'ASSIGNEE_DEACTIVATED', 'This person was deactivated.');
        } else {
          assigneeId = member.id;
        }
      }

      resolved.push({ p, target, skillIds, assigneeId });
    }

    // 4. Overlap (half-open intervals) between file rows and with the assignees' other shifts.
    type Slot = { line: number; startAt: Date; endAt: Date };
    const fileSlots = new Map<string, Slot[]>();
    const updatedIds = new Set<string>();
    for (const r of resolved) {
      if (r.target && !r.target.deletedAt && !badLines.has(r.p.line)) updatedIds.add(r.target.id);
      if (!r.p.range || !r.assigneeId) continue;
      const list = fileSlots.get(r.assigneeId) ?? [];
      list.push({ line: r.p.line, ...r.p.range });
      fileSlots.set(r.assigneeId, list);
    }
    if (fileSlots.size > 0) {
      const all = [...fileSlots.values()].flat();
      const minStart = Math.min(...all.map((s) => s.startAt.getTime()));
      const maxEnd = Math.max(...all.map((s) => s.endAt.getTime()));
      const existing = await db.shift.findMany({
        where: {
          organizationId: org.orgId,
          deletedAt: null,
          assignedMembershipId: { in: [...fileSlots.keys()] },
          startAt: { lt: new Date(maxEnd + DAY_MS) },
          endAt: { gt: new Date(minStart - DAY_MS) },
        },
        select: { id: true, startAt: true, endAt: true, assignedMembershipId: true },
        orderBy: { startAt: 'asc' },
      });
      const stored = new Map<string, Slot[]>();
      for (const s of existing) {
        // A shift updated by this file is represented by its row, never by its old time.
        if (updatedIds.has(s.id)) continue;
        const list = stored.get(s.assignedMembershipId!) ?? [];
        list.push({ line: 0, startAt: s.startAt, endAt: s.endAt });
        stored.set(s.assignedMembershipId!, list);
      }
      const overlapping = new Set<number>();
      for (const [assigneeId, slots] of fileSlots) {
        const sorted = [...slots].sort(
          (a, b) => a.startAt.getTime() - b.startAt.getTime() || a.line - b.line,
        );
        let latest: Slot | null = null; // the file row with the latest end so far
        for (const s of sorted) {
          if (latest && s.startAt < latest.endAt) overlapping.add(Math.max(s.line, latest.line));
          if (!latest || s.endAt > latest.endAt) latest = s;
        }
        for (const s of slots) {
          for (const e of stored.get(assigneeId) ?? []) {
            if (e.startAt >= s.endAt) break; // sorted by start
            if (s.startAt < e.endAt) overlapping.add(s.line);
          }
        }
      }
      for (const line of [...overlapping].sort((a, b) => a - b)) {
        err(line, null, 'OVERLAP', 'This person already has a shift at this time.');
      }
    }

    // 5. POSSIBLE_DUPLICATE, for rows without errors only. A shift this file updates is compared
    // by its new time (from its row), never by its old one.
    const existingKeys = new Set(
      sameStart
        .filter((s) => !updatedIds.has(s.id))
        .map((s) => dupKey(s.startAt, s.endAt, s.assignedMembershipId)),
    );
    for (const { p, assigneeId } of resolved) {
      if (p.externalId !== '' || !p.range || badLines.has(p.line)) continue;
      if (existingKeys.has(dupKey(p.range.startAt, p.range.endAt, assigneeId))) {
        warnings.push({
          row: p.line,
          code: 'POSSIBLE_DUPLICATE',
          message: 'A shift with the same time and assignee already exists.',
        });
      }
    }

    // 6. Ops for rows without errors.
    const ops: ShiftOp[] = [];
    for (const { p, target, skillIds, assigneeId } of resolved) {
      if (badLines.has(p.line) || !p.range) continue;
      const data: ShiftData = {
        ...p.range,
        skillIds,
        assignedMembershipId: assigneeId,
        location: p.location,
        notes: p.notes,
        externalId: null,
      };
      if (!target) {
        ops.push({
          kind: 'create',
          line: p.line,
          data: { ...data, externalId: plain(p.externalId) ? p.externalId : null },
        });
        continue;
      }
      const before: ShiftSnapshot = {
        startAt: target.startAt,
        endAt: target.endAt,
        skillIds: target.skills.map((s) => s.skillId).sort(),
        assignedMembershipId: target.assignedMembershipId,
        location: target.location,
        notes: target.notes,
        version: target.version,
      };
      const storedSkills = new Set(before.skillIds);
      const unchanged =
        data.startAt.getTime() === before.startAt.getTime() &&
        data.endAt.getTime() === before.endAt.getTime() &&
        data.assignedMembershipId === before.assignedMembershipId &&
        (data.location ?? '') === (before.location ?? '').trim() &&
        (data.notes ?? '') === (before.notes ?? '').trim() &&
        skillIds.length === storedSkills.size &&
        skillIds.every((id) => storedSkills.has(id));
      ops.push(
        unchanged
          ? { kind: 'unchanged', line: p.line, shiftId: target.id }
          : { kind: 'update', line: p.line, shiftId: target.id, data, before },
      );
    }

    errors.sort((a, b) => a.row - b.row);
    return {
      ops,
      errors,
      warnings,
      counts: {
        create: ops.filter((o) => o.kind === 'create').length,
        update: ops.filter((o) => o.kind === 'update').length,
        unchanged: ops.filter((o) => o.kind === 'unchanged').length,
      },
    };
  }
}
