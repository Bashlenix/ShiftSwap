import { localRangeToInstants, startOfLocalDay } from './local-time';

const TZ = 'Europe/Berlin';
const hours = (r: ReturnType<typeof localRangeToInstants>) => {
  if ('error' in r) throw new Error(r.error);
  return (r.endAt.getTime() - r.startAt.getTime()) / 3600_000;
};

describe('localRangeToInstants (org-local CSV times)', () => {
  it('converts a same-day shift to UTC instants', () => {
    expect(localRangeToInstants('2026-11-06', '18:00', '23:00', TZ)).toEqual({
      startAt: new Date('2026-11-06T17:00:00Z'),
      endAt: new Date('2026-11-06T22:00:00Z'),
    });
  });

  it('ends an overnight shift on the next day', () => {
    expect(localRangeToInstants('2026-11-06', '22:00', '06:00', TZ)).toEqual({
      startAt: new Date('2026-11-06T21:00:00Z'),
      endAt: new Date('2026-11-07T05:00:00Z'),
    });
  });

  it('treats end equal to start as the next day (24 h, too long)', () => {
    expect(localRangeToInstants('2026-11-06', '08:00', '08:00', TZ)).toEqual({
      error: 'SHIFT_TOO_LONG',
    });
  });

  it('is 9 h on the fall-back night and 7 h on the spring-forward night', () => {
    expect(hours(localRangeToInstants('2026-10-24', '22:00', '06:00', TZ))).toBe(9);
    expect(hours(localRangeToInstants('2027-03-27', '22:00', '06:00', TZ))).toBe(7);
  });

  it('stores the DST-night shifts at the right instants', () => {
    expect(localRangeToInstants('2026-10-24', '22:00', '06:00', TZ)).toEqual({
      startAt: new Date('2026-10-24T20:00:00Z'),
      endAt: new Date('2026-10-25T05:00:00Z'),
    });
    expect(localRangeToInstants('2027-03-27', '22:00', '06:00', TZ)).toEqual({
      startAt: new Date('2027-03-27T21:00:00Z'),
      endAt: new Date('2027-03-28T04:00:00Z'),
    });
  });

  it('rejects a local time inside the spring-forward gap', () => {
    expect(localRangeToInstants('2027-03-28', '02:30', '08:00', TZ)).toEqual({
      error: 'INVALID_TIME',
    });
    // The end can fall into the gap too (next day).
    expect(localRangeToInstants('2027-03-27', '22:00', '02:30', TZ)).toEqual({
      error: 'INVALID_TIME',
    });
  });

  it('rejects malformed dates and times', () => {
    for (const [date, start, end] of [
      ['2026-11-06', '24:00', '06:00'],
      ['2026-11-06', '7:5', '12:00'],
      ['2026-11-06', '07:00', '7:5'],
      ['2026-11-06', '07:60', '12:00'],
      ['2026-02-30', '07:00', '12:00'],
      ['06.11.2026', '07:00', '12:00'],
      ['', '07:00', '12:00'],
    ]) {
      expect(localRangeToInstants(date, start, end, TZ)).toEqual({ error: 'INVALID_FORMAT' });
    }
  });

  it('allows exactly 16 h and rejects 17 h', () => {
    expect(hours(localRangeToInstants('2026-11-06', '06:00', '22:00', TZ))).toBe(16);
    expect(localRangeToInstants('2026-11-06', '06:00', '23:00', TZ)).toEqual({
      error: 'SHIFT_TOO_LONG',
    });
  });

  describe('ambiguous fall-back hour (preferred instants)', () => {
    // Europe/Berlin 2026-10-25: 02:30 happens at 00:30Z (+02:00) and at 01:30Z (+01:00).
    const second = {
      startAt: new Date('2026-10-25T01:30:00Z'),
      endAt: new Date('2026-10-25T05:00:00Z'),
    };

    it('takes the earlier offset without a preference', () => {
      expect(localRangeToInstants('2026-10-25', '02:30', '06:00', TZ)).toEqual({
        startAt: new Date('2026-10-25T00:30:00Z'),
        endAt: new Date('2026-10-25T05:00:00Z'),
      });
    });

    it('keeps the stored instant when it has the same wall time', () => {
      expect(localRangeToInstants('2026-10-25', '02:30', '06:00', TZ, second)).toEqual(second);
    });

    it('ignores a preference with a different wall time', () => {
      expect(localRangeToInstants('2026-10-25', '03:00', '06:00', TZ, second)).toEqual({
        startAt: new Date('2026-10-25T02:00:00Z'),
        endAt: new Date('2026-10-25T05:00:00Z'),
      });
    });

    it('keeps a second-hour end too', () => {
      const pref = {
        startAt: new Date('2026-10-24T20:00:00Z'),
        endAt: new Date('2026-10-25T01:30:00Z'),
      };
      expect(localRangeToInstants('2026-10-24', '22:00', '02:30', TZ, pref)).toEqual(pref);
    });
  });

  describe.each([
    ['summer', '2026-07-01T12:00:00Z'],
    ['winter', '2026-12-01T12:00:00Z'],
  ])('independent of the current date (now = %s)', (_name, now) => {
    beforeEach(() => {
      jest.useFakeTimers({ now: new Date(now) });
    });
    afterEach(() => {
      jest.useRealTimers();
    });
    const pref = {
      startAt: new Date('2026-10-25T01:30:00Z'),
      endAt: new Date('2026-10-25T05:00:00Z'),
    };

    it('start: first occurrence without a preference, stored instant with one', () => {
      expect(localRangeToInstants('2026-10-25', '02:30', '06:00', TZ)).toEqual({
        startAt: new Date('2026-10-25T00:30:00Z'),
        endAt: new Date('2026-10-25T05:00:00Z'),
      });
      expect(localRangeToInstants('2026-10-25', '02:30', '06:00', TZ, pref)).toEqual(pref);
    });

    it('end: first occurrence without a preference, stored instant with one', () => {
      const p = {
        startAt: new Date('2026-10-24T20:00:00Z'),
        endAt: new Date('2026-10-25T01:30:00Z'),
      };
      expect(localRangeToInstants('2026-10-24', '22:00', '02:30', TZ)).toEqual({
        startAt: p.startAt,
        endAt: new Date('2026-10-25T00:30:00Z'),
      });
      expect(localRangeToInstants('2026-10-24', '22:00', '02:30', TZ, p)).toEqual(p);
    });

    it('still reports the spring-forward gap', () => {
      expect(localRangeToInstants('2027-03-28', '02:30', '06:00', TZ)).toEqual({
        error: 'INVALID_TIME',
      });
    });
  });
});

describe('startOfLocalDay', () => {
  const nows = ['2026-01-15T00:00:00Z', '2026-07-15T00:00:00Z', '2026-11-01T06:00:00Z'];
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['Europe/Berlin', '2026-10-25', '2026-10-24T22:00:00.000Z'], // fall-back day, midnight is fine
    ['America/Havana', '2026-11-01', '2026-11-01T04:00:00.000Z'], // midnight happens twice: first
    ['America/Havana', '2026-03-08', '2026-03-08T05:00:00.000Z'], // midnight skipped: 01:00
    ['America/Sao_Paulo', '2018-11-04', '2018-11-04T03:00:00.000Z'], // midnight skipped: 01:00
  ])('is the first instant of the day in %s on %s, whatever the current date', (tz, day, iso) => {
    for (const now of nows) {
      jest.spyOn(Date, 'now').mockReturnValue(new Date(now).getTime());
      expect(startOfLocalDay(day, tz).toUTC().toISO()).toBe(iso);
    }
  });
});
