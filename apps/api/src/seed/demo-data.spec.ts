import { DateTime } from 'luxon';
import { demoInstant, demoShiftWindow } from './demo-data';

const TZ = 'Europe/Berlin';

describe('demoInstant', () => {
  const day = (iso: string) => DateTime.fromISO(iso, { zone: TZ }).startOf('day');

  it('maps org-local wall time to the UTC instant', () => {
    expect(demoInstant(day('2026-07-01'), 1, '07:00', TZ).toISOString()).toBe(
      '2026-07-02T05:00:00.000Z',
    );
    expect(demoInstant(day('2026-12-01'), 0, '07:00', TZ).toISOString()).toBe(
      '2026-12-01T06:00:00.000Z',
    );
  });

  it('handles the autumn DST day (shift starts 2026-10-24, clocks go back that night)', () => {
    const today = day('2026-10-24');
    // Overnight: end <= start rolls to the next day; 22:00 CEST -> 06:00 CET = 9 h.
    const { startAt: start, endAt: end } = demoShiftWindow(
      today,
      { dayOffset: 0, start: '22:00', end: '06:00' },
      TZ,
    );
    expect(demoInstant(today, 0, '22:00', TZ).getTime()).toBe(start.getTime());
    expect(start.toISOString()).toBe('2026-10-24T20:00:00.000Z');
    expect(end.toISOString()).toBe('2026-10-25T05:00:00.000Z');
    expect((end.getTime() - start.getTime()) / 60000).toBe(540);
  });

  it('2026-10-25 (25 h day): wall times use the offset in force then', () => {
    const today = day('2026-10-25');
    expect(demoInstant(today, 0, '01:00', TZ).toISOString()).toBe('2026-10-24T23:00:00.000Z'); // CEST
    expect(demoInstant(today, 0, '07:00', TZ).toISOString()).toBe('2026-10-25T06:00:00.000Z'); // CET
    expect(demoInstant(today, 1, '07:00', TZ).toISOString()).toBe('2026-10-26T06:00:00.000Z');
    expect(demoInstant(day('2026-10-24'), 1, '07:00', TZ).toISOString()).toBe(
      '2026-10-25T06:00:00.000Z',
    );
  });

  it('2027-03-28 (23 h day): wall times use the offset in force then', () => {
    const today = day('2027-03-28');
    expect(demoInstant(today, 0, '01:00', TZ).toISOString()).toBe('2027-03-28T00:00:00.000Z'); // CET
    expect(demoInstant(today, 0, '07:00', TZ).toISOString()).toBe('2027-03-28T05:00:00.000Z'); // CEST
    expect(demoInstant(today, 0, '02:30', TZ).toISOString()).toBe('2027-03-28T01:30:00.000Z'); // skipped
    expect(demoInstant(day('2027-03-27'), 1, '07:00', TZ).toISOString()).toBe(
      '2027-03-28T05:00:00.000Z',
    );
    const { startAt, endAt } = demoShiftWindow(
      day('2027-03-27'),
      { dayOffset: 0, start: '22:00', end: '06:00' },
      TZ,
    );
    expect(startAt.toISOString()).toBe('2027-03-27T21:00:00.000Z');
    expect(endAt.toISOString()).toBe('2027-03-28T04:00:00.000Z');
  });
});
