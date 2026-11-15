import { formatShiftTime } from '../lib/format';
import { cn } from '../lib/utils';

const partsFormat = (timeZone: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' });

/** Weekday, day number and month of an instant in `timeZone`, e.g. `Sat`, `14`, `Nov`. */
function dayParts(instant: string, timeZone: string) {
  const p = Object.fromEntries(
    partsFormat(timeZone)
      .formatToParts(new Date(instant))
      .map((x) => [x.type, x.value]),
  );
  return { weekday: p.weekday, day: p.day, month: p.month };
}

/** Scheduled hours between two instants, rounded to one decimal: `7.5`. Never pay. */
export function hoursBetween(startAt: string, endAt: string): number {
  return Math.round(((Date.parse(endAt) - Date.parse(startAt)) / 3_600_000) * 10) / 10;
}

/** `5 hours`, `7.5 hours`, `1 hour`. */
export function shiftHours(startAt: string, endAt: string): string {
  const h = hoursBetween(startAt, endAt);
  return `${h} ${h === 1 ? 'hour' : 'hours'}`;
}

/** A small calendar tile for the shift's start day. Decorative: the heading carries the date. */
export function DateTile({
  startAt,
  timezone,
  className,
}: {
  startAt: string;
  timezone: string;
  className?: string;
}) {
  const { weekday, day, month } = dayParts(startAt, timezone);
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-14 shrink-0 flex-col items-center justify-center rounded-2xl border border-line bg-well leading-none',
        className,
      )}
    >
      <span className="text-[0.65rem] font-semibold tracking-wider text-muted uppercase">
        {weekday}
      </span>
      <span className="mt-1 text-xl font-semibold tabular-nums">{day}</span>
      <span className="mt-0.5 text-[0.65rem] text-muted">{month}</span>
    </span>
  );
}

/**
 * The time range as the visible heading text. The date sits in the `DateTile` next to it, so it
 * is repeated here for screen readers only: the heading reads exactly like `formatShiftTime`
 * (`Sat 14 Nov, 18:00–23:00`), which is how the shift is named everywhere else.
 */
export function ShiftTimeHeading({
  startAt,
  endAt,
  timezone,
  as: Tag = 'h2',
  className,
}: {
  startAt: string;
  endAt: string;
  timezone: string;
  as?: 'h2' | 'h3';
  className?: string;
}) {
  const full = formatShiftTime(startAt, endAt, timezone);
  const comma = full.indexOf(', ');
  // Only a same-day `date, time–time` label is split. Anything else (an overnight shift that
  // names its end date, or a changed format) stays fully visible.
  const split = comma > 0 && !full.includes('→');
  return (
    <Tag className={cn('font-semibold tracking-tight tabular-nums', className)}>
      {split ? (
        <>
          <span className="sr-only">{full.slice(0, comma + 2)}</span>
          {full.slice(comma + 2)}
        </>
      ) : (
        full
      )}
    </Tag>
  );
}
