import { DateTime } from 'luxon';

/** Same limit as `createShiftSchema` (packages/shared/src/shifts.ts). */
export const MAX_SHIFT_MS = 16 * 60 * 60 * 1000;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export type LocalRangeError = 'INVALID_FORMAT' | 'INVALID_TIME' | 'SHIFT_TOO_LONG';

/** `YYYY-MM-DD` naming a real calendar day. */
export function isLocalDate(date: string): boolean {
  return DATE.test(date) && DateTime.fromISO(date, { zone: 'UTC' }).isValid;
}

/** `HH:mm`, 00:00–23:59 (two digits each). */
export function isLocalTime(time: string): boolean {
  return TIME.test(time);
}

/**
 * The instant of a valid date and time in `tz`, or null when that wall-clock time does not exist
 * there (spring-forward gap). An ambiguous fall-back time resolves to its first occurrence (the
 * earlier instant), or to `prefer` when that instant shows this wall time. The result never
 * depends on the current date: both candidate offsets are taken from a day before and after.
 */
export function localInstant(
  date: string,
  time: string,
  tz: string,
  prefer?: Date,
): DateTime | null {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  if (!DateTime.fromObject({ year, month, day, hour, minute }, { zone: 'UTC' }).isValid)
    return null;
  const naive = Date.UTC(year, month - 1, day, hour, minute);
  const DAY = 24 * 3600_000;
  const offsets = new Set(
    [naive - DAY, naive + DAY].map((t) => DateTime.fromMillis(t, { zone: tz }).offset),
  );
  const matches = [...offsets]
    .map((o) => DateTime.fromMillis(naive - o * 60_000, { zone: tz }))
    .filter(
      (d) =>
        d.year === year &&
        d.month === month &&
        d.day === day &&
        d.hour === hour &&
        d.minute === minute,
    )
    .sort((x, y) => x.toMillis() - y.toMillis());
  if (matches.length === 0) return null;
  return matches.find((d) => prefer && d.toMillis() === prefer.getTime()) ?? matches[0];
}

/**
 * The first instant of the calendar day `date` (YYYY-MM-DD) in `tz`: its first midnight, or the
 * moment the day starts when midnight is skipped by a clock change. Like `localInstant`, it
 * never depends on the current date (luxon's `startOf('day')` does, on such days).
 */
export function startOfLocalDay(date: string, tz: string): DateTime {
  const midnight = localInstant(date, '00:00', tz);
  if (midnight) return midnight;
  // Midnight does not exist: the day starts when the gap ends (the later candidate).
  const [year, month, day] = date.split('-').map(Number);
  const naive = Date.UTC(year, month - 1, day);
  const DAY = 24 * 3600_000;
  const offsets = new Set(
    [naive - DAY, naive + DAY].map((t) => DateTime.fromMillis(t, { zone: tz }).offset),
  );
  return DateTime.fromMillis(Math.max(...[...offsets].map((o) => naive - o * 60_000)), {
    zone: tz,
  });
}

/**
 * Converts an org-local CSV row (`date` YYYY-MM-DD, `start`/`end` HH:mm) to UTC instants.
 * `end <= start` ends on the next day. A wall-clock time that does not exist in `tz` gives
 * INVALID_TIME; more than 16 h gives SHIFT_TOO_LONG. `prefer` (the stored instants of the shift
 * being updated) resolves an ambiguous fall-back wall time to the stored instant. A caller that
 * re-resolves with `prefer` later passes `checkLength: false` and checks `MAX_SHIFT_MS` itself.
 */
export function localRangeToInstants(
  date: string,
  start: string,
  end: string,
  tz: string,
  prefer?: { startAt: Date; endAt: Date },
  opts: { checkLength?: boolean } = {},
): { startAt: Date; endAt: Date } | { error: LocalRangeError } {
  if (!isLocalDate(date) || !isLocalTime(start) || !isLocalTime(end)) {
    return { error: 'INVALID_FORMAT' };
  }
  const overnight = end <= start; // HH:mm compares lexicographically
  const endDate = overnight
    ? DateTime.fromISO(date, { zone: 'UTC' }).plus({ days: 1 }).toISODate()!
    : date;
  const startAt = localInstant(date, start, tz, prefer?.startAt);
  const endAt = localInstant(endDate, end, tz, prefer?.endAt);
  if (!startAt || !endAt) return { error: 'INVALID_TIME' };
  const ms = endAt.toMillis() - startAt.toMillis();
  if (ms <= 0) return { error: 'INVALID_TIME' }; // defensive: end must be after start
  if (opts.checkLength !== false && ms > MAX_SHIFT_MS) return { error: 'SHIFT_TOO_LONG' };
  return { startAt: startAt.toJSDate(), endAt: endAt.toJSDate() };
}
