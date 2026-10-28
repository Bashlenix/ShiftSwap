import { DateTime } from 'luxon';
import type { PreferenceEntry } from '@shiftswap/shared';
import { preferenceForShift, slotOf, touchedSlots } from './preference';

const TZ = 'Europe/Berlin';
// 2026-11-04 is a Wednesday (weekday 2), 2026-11-07 a Saturday (weekday 5), 2026-11-08 a Sunday (6).
const at = (iso: string) => DateTime.fromISO(iso, { zone: TZ }).toJSDate();
const shift = (from: string, to: string) => ({ startAt: at(from), endAt: at(to) });
const entry = (
  weekday: number,
  slot: PreferenceEntry['slot'],
  value: PreferenceEntry['value'],
): PreferenceEntry => ({ weekday, slot, value });

describe('slotOf', () => {
  it('maps local hours to slots', () => {
    expect(slotOf(4)).toBe('EVENING');
    expect(slotOf(5)).toBe('MORNING');
    expect(slotOf(11)).toBe('MORNING');
    expect(slotOf(12)).toBe('AFTERNOON');
    expect(slotOf(16)).toBe('AFTERNOON');
    expect(slotOf(17)).toBe('EVENING');
    expect(slotOf(0)).toBe('EVENING');
  });
});

describe('touchedSlots', () => {
  it('lists slots in the order first touched', () => {
    expect(touchedSlots(shift('2026-11-04T10:00', '2026-11-04T14:00'), TZ)).toEqual([
      'MORNING',
      'AFTERNOON',
    ]);
  });
  it('treats the end as exclusive', () => {
    expect(touchedSlots(shift('2026-11-04T12:00', '2026-11-04T17:00'), TZ)).toEqual(['AFTERNOON']);
  });
  it('covers overnight shifts', () => {
    expect(touchedSlots(shift('2026-11-07T22:00', '2026-11-08T06:00'), TZ)).toEqual([
      'EVENING',
      'MORNING',
    ]);
  });
  it('treats 04:00-05:00 as evening', () => {
    expect(touchedSlots(shift('2026-11-04T04:00', '2026-11-04T05:00'), TZ)).toEqual(['EVENING']);
  });
});

describe('touchedSlots on DST transition days (Europe/Berlin)', () => {
  const utc = (from: string, to: string) => ({
    startAt: new Date(from),
    endAt: new Date(to),
  });

  it('2026-10-25 (25 h day): walks every slot of the repeated hour day', () => {
    // 00:00 CEST -> 2026-10-26 00:00 CET
    expect(touchedSlots(utc('2026-10-24T22:00:00Z', '2026-10-25T23:00:00Z'), TZ)).toEqual([
      'EVENING',
      'MORNING',
      'AFTERNOON',
    ]);
  });
  it('2026-10-25: a shift across the repeated 02:00-03:00 hour stays in EVENING', () => {
    // 02:30 CEST -> 02:30 CET
    expect(touchedSlots(utc('2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z'), TZ)).toEqual([
      'EVENING',
    ]);
  });
  it('2026-10-25: boundaries land on local 05:00, not 24 h arithmetic', () => {
    // ends 04:59 CET (03:59Z) -> still EVENING; 05:01 CET (04:01Z) -> MORNING too
    expect(touchedSlots(utc('2026-10-24T23:00:00Z', '2026-10-25T03:59:00Z'), TZ)).toEqual([
      'EVENING',
    ]);
    expect(touchedSlots(utc('2026-10-24T23:00:00Z', '2026-10-25T04:01:00Z'), TZ)).toEqual([
      'EVENING',
      'MORNING',
    ]);
  });
  it('2027-03-28 (23 h day): overnight shift over the gap', () => {
    // 01:30 CET -> 06:00 CEST
    expect(touchedSlots(utc('2027-03-28T00:30:00Z', '2027-03-28T04:00:00Z'), TZ)).toEqual([
      'EVENING',
      'MORNING',
    ]);
  });
  it('2027-03-28: boundaries land on local 05:00 CEST (03:00Z)', () => {
    expect(touchedSlots(utc('2027-03-27T23:00:00Z', '2027-03-28T02:59:00Z'), TZ)).toEqual([
      'EVENING',
    ]);
    expect(touchedSlots(utc('2027-03-27T23:00:00Z', '2027-03-28T03:01:00Z'), TZ)).toEqual([
      'EVENING',
      'MORNING',
    ]);
  });
  it('2027-03-28: the whole 23 h day', () => {
    expect(touchedSlots(utc('2027-03-27T23:00:00Z', '2027-03-28T22:00:00Z'), TZ)).toEqual([
      'EVENING',
      'MORNING',
      'AFTERNOON',
    ]);
  });
});

describe('preferenceForShift', () => {
  it('returns PREFERRED for a matching preferred slot', () => {
    expect(
      preferenceForShift(
        [entry(2, 'EVENING', 'PREFERRED')],
        shift('2026-11-04T18:00', '2026-11-04T23:00'),
        TZ,
      ),
    ).toBe('PREFERRED');
  });
  it('the worst touched slot wins', () => {
    expect(
      preferenceForShift(
        [entry(2, 'MORNING', 'PREFERRED'), entry(2, 'AFTERNOON', 'AVOID')],
        shift('2026-11-04T10:00', '2026-11-04T14:00'),
        TZ,
      ),
    ).toBe('AVOID');
  });
  it('uses the start weekday for overnight shifts', () => {
    const s = shift('2026-11-07T22:00', '2026-11-08T06:00');
    expect(preferenceForShift([entry(5, 'MORNING', 'AVOID')], s, TZ)).toBe('AVOID');
    expect(preferenceForShift([entry(6, 'MORNING', 'AVOID')], s, TZ)).toBe('NEUTRAL');
  });
  it('is NEUTRAL without entries', () => {
    expect(preferenceForShift([], shift('2026-11-04T10:00', '2026-11-04T14:00'), TZ)).toBe(
      'NEUTRAL',
    );
  });
  it('mixes PREFERRED with untouched neutral as NEUTRAL', () => {
    expect(
      preferenceForShift(
        [entry(2, 'MORNING', 'PREFERRED')],
        shift('2026-11-04T10:00', '2026-11-04T14:00'),
        TZ,
      ),
    ).toBe('NEUTRAL');
  });
});
