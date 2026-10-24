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
 * there (spring-forward gap). luxon moves such times forward, so the built time's hour and minute
 * differ from the input. An ambiguous fall-back time takes luxon's earlier (summer-time) offset.
 */
export function localInstant(
  date: string,
  time: string,
  tz: string,
  prefer?: Date,
): DateTime | null {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const dt = DateTime.fromObject({ year, month, day, hour, minute }, { zone: tz });
  if (!dt.isValid || dt.hour !== hour || dt.minute !== minute) return null;
  if (prefer) {
    // An ambiguous wall time (fall-back hour) exists at two offsets: keep the stored instant
    // when it shows this wall time, so a re-import does not move the shift by an hour.
    const p = DateTime.fromJSDate(prefer, { zone: tz });
    if (
      p.year === year &&
      p.month === month &&
      p.day === day &&
      p.hour === hour &&
      p.minute === minute
    ) {
      return p;
    }
  }
  return dt;
}

/**
 * Converts an org-local CSV row (`date` YYYY-MM-DD, `start`/`end` HH:mm) to UTC instants.
 * `end <= start` ends on the next day. A wall-clock time that does not exist in `tz` gives
 * INVALID_TIME; more than 16 h gives SHIFT_TOO_LONG. `prefer` (the stored instants of the shift
 * being updated) resolves an ambiguous fall-back wall time to the stored instant.
 */
export function localRangeToInstants(
  date: string,
  start: string,
  end: string,
  tz: string,
  prefer?: { startAt: Date; endAt: Date },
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
  if (ms > MAX_SHIFT_MS) return { error: 'SHIFT_TOO_LONG' };
  return { startAt: startAt.toJSDate(), endAt: endAt.toJSDate() };
}
