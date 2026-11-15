import { DateTime } from 'luxon';
import {
  DEMO_NOTIFICATIONS,
  DEMO_OFFERS,
  DEMO_SHIFTS,
  DEMO_TRADES,
  demoInstant,
  demoShiftWindow,
} from './demo-data';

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

describe('DEMO_NOTIFICATIONS', () => {
  it('keeps the recipients and counts', () => {
    expect(DEMO_NOTIFICATIONS.map((n) => [n.recipient, n.type])).toEqual([
      ['tom@shiftswap.test', 'ACCEPTANCE_RECEIVED'],
      ['tom@shiftswap.test', 'ACCEPTANCE_RECEIVED'],
      ['anna@shiftswap.test', 'OFFER_CREATED'],
    ]);
  });

  it("names Tom's acceptances after the seeded acceptors and the offer owner", () => {
    const accepted = DEMO_NOTIFICATIONS.filter((n) => n.type === 'ACCEPTANCE_RECEIVED');
    const offer = DEMO_OFFERS.find((o) => o.shift === 'L5')!;
    expect(accepted.map((n) => n.actor)).toEqual(offer.acceptances);
    expect(accepted.every((n) => n.owner === offer.originalOwner)).toBe(true);
  });

  it('gives the open-shift notification no ids (no owner)', () => {
    const created = DEMO_NOTIFICATIONS.find((n) => n.type === 'OFFER_CREATED')!;
    expect(created.actor).toBeUndefined();
    expect(created.owner).toBeUndefined();
  });
});

describe('DEMO_SHIFTS exchange opt-ins', () => {
  const optedIn = DEMO_SHIFTS.filter((s) => s.openToExchange);

  it("opts in Mia's overnight L8 and Anna's L9: assigned shifts of two different people", () => {
    expect(optedIn.map((s) => [s.key, s.assignee])).toEqual([
      ['L8', 'mia@shiftswap.test'],
      ['L9', 'anna@shiftswap.test'],
    ]);
  });

  const held = new Set([
    ...DEMO_OFFERS.map((o) => o.shift),
    ...DEMO_TRADES.flatMap((t) => [t.initiatorShift, t.counterpartyShift]),
  ]);

  it('keeps opted-in shifts out of the seeded offers and exchange', () => {
    expect(optedIn.filter((s) => held.has(s.key))).toEqual([]);
  });

  it("gives Mia's L8 a free, not opted-in Service shift of a colleague (a potential match on a fresh seed)", () => {
    const l10 = DEMO_SHIFTS.find((s) => s.key === 'L10')!;
    expect(l10).toMatchObject({
      org: 'lindenhof',
      skills: ['Service'],
      assignee: 'lukas@shiftswap.test',
    });
    expect(l10.openToExchange).toBeUndefined();
    expect(held.has('L10')).toBe(false);
  });
});
