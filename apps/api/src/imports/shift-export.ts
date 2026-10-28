import { Injectable } from '@nestjs/common';
import { stringify } from 'csv-stringify/sync';
import { DateTime } from 'luxon';
import { SHIFT_CSV_COLUMNS } from '@shiftswap/shared';
import { DomainError } from '../common/domain-error';
import { PrismaService } from '../prisma/prisma.service';
import type { OrgContext } from '../tenancy/org-context.decorator';
import { isLocalDate, startOfLocalDay } from './local-time';

/** Longest export range in days, both ends included. */
export const MAX_EXPORT_DAYS = 366;

const invalid = (path: string, message: string) =>
  new DomainError('VALIDATION_FAILED', 'Request validation failed', {
    issues: [{ path, message }],
  });

/** Validates `from` / `to` (YYYY-MM-DD, `from <= to`, at most 366 days). */
export function parseExportRange(from: unknown, to: unknown): { from: string; to: string } {
  for (const [path, v] of [
    ['from', from],
    ['to', to],
  ] as const) {
    if (typeof v !== 'string' || !isLocalDate(v))
      throw invalid(path, 'Use the date format YYYY-MM-DD');
  }
  const [f, t] = [from as string, to as string];
  const days = DateTime.fromISO(t, { zone: 'UTC' }).diff(
    DateTime.fromISO(f, { zone: 'UTC' }),
    'days',
  ).days;
  if (days < 0) throw invalid('to', 'to must not be before from');
  if (days + 1 > MAX_EXPORT_DAYS)
    throw invalid('to', `The range can be at most ${MAX_EXPORT_DAYS} days`);
  return { from: f, to: t };
}

/**
 * CSV-injection guard: a leading ' before = + - @ (the import strips exactly one). A value that
 * already starts with ' before a trigger gets another one, so `'=x` exports as `''=x`.
 */
export const escapeCell = (value: string): string =>
  /^'*[=+\-@]/.test(value) ? `'${value}` : value;

/** Writes shifts in the import format, so re-importing the file reports every row unchanged. */
@Injectable()
export class ShiftExporter {
  constructor(private readonly prisma: PrismaService) {}

  async csv(org: OrgContext, range: { from: string; to: string }): Promise<string> {
    const tz = org.timezone;
    const start = startOfLocalDay(range.from, tz);
    const end = startOfLocalDay(
      DateTime.fromISO(range.to, { zone: 'UTC' }).plus({ days: 1 }).toISODate()!,
      tz,
    );
    const shifts = await this.prisma.shift.findMany({
      where: {
        organizationId: org.orgId,
        deletedAt: null,
        startAt: { gte: start.toJSDate(), lt: end.toJSDate() },
      },
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
      include: {
        skills: { select: { skill: { select: { name: true } } } },
        assignedMembership: { select: { id: true, externalId: true } },
      },
    });
    const records = shifts.map((s) => {
      const startAt = DateTime.fromJSDate(s.startAt, { zone: tz });
      const endAt = DateTime.fromJSDate(s.endAt, { zone: tz });
      const cells: Record<(typeof SHIFT_CSV_COLUMNS)[number], string> = {
        external_id: s.externalId ?? `shiftswap:${s.id}`,
        date: startAt.toFormat('yyyy-MM-dd'),
        start: startAt.toFormat('HH:mm'),
        end: endAt.toFormat('HH:mm'),
        required_skills: s.skills
          .map((k) => k.skill.name)
          .sort()
          .join(';'),
        assignee_external_id: s.assignedMembership
          ? (s.assignedMembership.externalId ?? `shiftswap:${s.assignedMembership.id}`)
          : '',
        location: s.location ?? '',
        notes: s.notes ?? '',
      };
      return SHIFT_CSV_COLUMNS.map((c) => escapeCell(cells[c]));
    });
    return stringify([[...SHIFT_CSV_COLUMNS], ...records], {
      delimiter: ',',
      record_delimiter: '\n',
    });
  }
}
