import type { Preference } from '@shiftswap/shared';
import { DateTime } from 'luxon';
import { checkTrade, checkTradeSide, rankTradeOptions, type TradeSide } from './trade';
import type {
  Candidate,
  EligibilityContext,
  OrgPolicy,
  ScheduledShift,
  TargetShift,
} from './types';

const TZ = 'Europe/Berlin';
const at = (s: string) => DateTime.fromISO(s, { zone: TZ }).toJSDate();
const sh = (id: string, a: string, b: string): ScheduledShift => ({
  id,
  startAt: at(a),
  endAt: at(b),
});
const target = (s: ScheduledShift, owner: string, skills: string[] = ['S']): TargetShift => ({
  ...s,
  requiredSkillIds: skills,
  assignedMembershipId: owner,
});

const org: OrgPolicy = {
  timezone: TZ,
  defaultWeeklyLimitMin: 2400,
  minRestMin: 660,
  maxDailyMin: 600,
};
const person = (id: string, over: Partial<Candidate> = {}): Candidate => ({
  id,
  status: 'ACTIVE',
  hasLogin: true,
  skillIds: ['S'],
  weeklyLimitMin: null,
  ...over,
});
const ctx = (
  c: Candidate,
  shifts: ScheduledShift[],
  over: Partial<EligibilityContext> = {},
): EligibilityContext => ({
  org,
  candidate: c,
  candidateShifts: shifts,
  unavailability: [],
  ...over,
});

// Anna works X (Fri evening), Ben works Y (Sat evening).
const X = sh('X', '2026-11-13T17:00', '2026-11-13T23:00');
const Y = sh('Y', '2026-11-14T17:00', '2026-11-14T23:00');
const annaSide = (over: Partial<EligibilityContext> = {}, shifts = [X]): TradeSide => ({
  ctx: ctx(person('anna'), shifts, over),
  outgoingShiftId: 'X',
  incoming: target(Y, 'ben'),
});
const benSide = (over: Partial<EligibilityContext> = {}, shifts = [Y]): TradeSide => ({
  ctx: ctx(person('ben'), shifts, over),
  outgoingShiftId: 'Y',
  incoming: target(X, 'anna'),
});

describe('checkTrade', () => {
  it('passes a clean exchange on both sides', () => {
    expect(checkTrade(annaSide(), benSide())).toEqual({
      initiator: { eligible: true, failedRules: [] },
      counterparty: { eligible: true, failedRules: [] },
      ready: true,
    });
  });

  it('removes the outgoing shift before checking: swapping two overlapping shifts is fine', () => {
    const A = sh('A', '2026-11-13T17:00', '2026-11-13T23:00');
    const B = sh('B', '2026-11-13T18:00', '2026-11-13T23:30');
    const anna: TradeSide = {
      ctx: ctx(person('anna'), [A]),
      outgoingShiftId: 'A',
      incoming: target(B, 'ben'),
    };
    const ben: TradeSide = {
      ctx: ctx(person('ben'), [B]),
      outgoingShiftId: 'B',
      incoming: target(A, 'anna'),
    };
    expect(checkTrade(anna, ben).ready).toBe(true);
  });

  it('MISSING_SKILL on the side that receives a shift it cannot do', () => {
    const r = checkTrade(annaSide(), { ...benSide(), incoming: target(X, 'anna', ['BAR']) });
    expect(r.counterparty.failedRules).toEqual(['MISSING_SKILL']);
    expect(r.initiator.eligible).toBe(true);
    expect(r.ready).toBe(false);
  });

  it('OVERLAP with another shift the person keeps', () => {
    const other = sh('O', '2026-11-14T16:00', '2026-11-14T18:00');
    expect(checkTradeSide(annaSide({}, [X, other])).failedRules).toEqual(['OVERLAP']);
  });

  it('UNAVAILABLE in the incoming shift', () => {
    const r = checkTradeSide(
      annaSide({
        unavailability: [{ startAt: at('2026-11-14T20:00'), endAt: at('2026-11-14T21:00') }],
      }),
    );
    expect(r.failedRules).toEqual(['UNAVAILABLE']);
  });

  it('MIN_REST against a kept early shift the next morning', () => {
    const early = sh('E', '2026-11-15T06:00', '2026-11-15T10:00');
    expect(checkTradeSide(annaSide({}, [X, early])).failedRules).toEqual(['MIN_REST']);
  });

  it('DAILY_LIMIT when the incoming shift lands on a day already worked', () => {
    const morning = sh('M', '2026-11-14T06:00', '2026-11-14T10:00'); // 4h + 6h incoming = 10h, rest is 7h
    const r = checkTradeSide(
      annaSide({ org: { ...org, minRestMin: 0, maxDailyMin: 540 } }, [X, morning]),
    );
    expect(r.failedRules).toEqual(['DAILY_LIMIT']);
  });

  it('WEEKLY_LIMIT counts the final schedule (outgoing removed, incoming added)', () => {
    // Incoming is 6h, outgoing 6h: a person at exactly the limit stays at it and passes.
    const limit = { ...org, defaultWeeklyLimitMin: 360 };
    expect(checkTradeSide(annaSide({ org: limit })).eligible).toBe(true);
    // A longer incoming shift tips them over.
    const longY = sh('Y', '2026-11-14T15:00', '2026-11-14T23:00');
    const side = { ...annaSide({ org: limit }), incoming: target(longY, 'ben') };
    expect(checkTradeSide(side).failedRules).toEqual(['WEEKLY_LIMIT']);
  });

  it('NOT_ACTIVE for a deactivated person', () => {
    const side = { ...annaSide(), ctx: ctx(person('anna', { status: 'DEACTIVATED' }), [X]) };
    expect(checkTradeSide(side).failedRules).toEqual(['NOT_ACTIVE']);
  });

  it('overnight incoming shift counts toward its start day and is checked for rest', () => {
    const night = sh('N', '2026-11-14T22:00', '2026-11-15T06:00');
    const nextMorning = sh('K', '2026-11-15T12:00', '2026-11-15T16:00'); // 6h rest after 06:00
    const side: TradeSide = {
      ctx: ctx(person('anna'), [X, nextMorning]),
      outgoingShiftId: 'X',
      incoming: target(night, 'ben'),
    };
    expect(checkTradeSide(side).failedRules).toEqual(['MIN_REST']);
  });

  it('handles the DST change (29 Mar 2026): a 01:00–05:00 local shift is 3 real hours', () => {
    const dst = sh('D', '2026-03-29T01:00', '2026-03-29T05:00');
    const out = sh('X', '2026-03-27T17:00', '2026-03-27T20:00');
    const side: TradeSide = {
      ctx: ctx(person('anna'), [out], { org: { ...org, maxDailyMin: 180 } }),
      outgoingShiftId: 'X',
      incoming: target(dst, 'ben'),
    };
    expect(checkTradeSide(side).eligible).toBe(true);
  });

  it('cross-week exchange: each side is counted in the week of its incoming shift only', () => {
    // Anna gives X (Fri 13 Nov, week A), gets Y (Mon 16 Nov, week B); Ben the reverse.
    const XA = sh('X', '2026-11-13T17:00', '2026-11-13T23:00'); // 360 min, week A
    const YB = sh('Y', '2026-11-16T09:00', '2026-11-16T15:00'); // 360 min, week B
    const annaA = sh('AA', '2026-11-10T09:00', '2026-11-10T15:00'); // 360, week A
    const annaB = sh('AB', '2026-11-18T09:00', '2026-11-18T13:00'); // 240, week B
    const benA = sh('BA', '2026-11-11T09:00', '2026-11-11T13:00'); // 240, week A
    const benB = sh('BB', '2026-11-19T09:00', '2026-11-19T13:00'); // 240, week B
    const weekly600 = { ...org, defaultWeeklyLimitMin: 600 };
    const anna = (shifts: ScheduledShift[]): TradeSide => ({
      ctx: ctx(person('anna'), shifts, { org: weekly600 }),
      outgoingShiftId: 'X',
      incoming: target(YB, 'ben'),
    });
    const ben = (shifts: ScheduledShift[]): TradeSide => ({
      ctx: ctx(person('ben'), shifts, { org: weekly600 }),
      outgoingShiftId: 'Y',
      incoming: target(XA, 'anna'),
    });

    // Anna week B: incoming 360 + AB 240 = 600 (X outgoing, removed) <= 600.
    // (If her outgoing X's week A were counted instead: incoming Y 360 + AA 360 = 720 > 600, so this pins the week.)
    // Ben week A: incoming 360 + BA 240 = 600 (Y outgoing, removed) <= 600.
    expect(checkTrade(anna([XA, annaA, annaB]), ben([YB, benA, benB]))).toEqual({
      initiator: { eligible: true, failedRules: [] },
      counterparty: { eligible: true, failedRules: [] },
      ready: true,
    });

    // Ben also works Thu 12 Nov 09:00–15:00 (360, week A): 360 + 240 + 360 = 960 > 600.
    const benExtraA = sh('BC', '2026-11-12T09:00', '2026-11-12T15:00');
    expect(checkTrade(anna([XA, annaA, annaB]), ben([YB, benA, benB, benExtraA]))).toEqual({
      initiator: { eligible: true, failedRules: [] },
      counterparty: { eligible: false, failedRules: ['WEEKLY_LIMIT'] },
      ready: false,
    });

    // Initiator side: Anna also works Thu 19 Nov 09:00–13:00 (240, week B):
    // 360 + AB 240 + 240 = 840 > 600. Ben stays clean (week A: 360 + 240 = 600).
    const annaExtraB = sh('AC', '2026-11-19T09:00', '2026-11-19T13:00');
    expect(checkTrade(anna([XA, annaA, annaB, annaExtraB]), ben([YB, benA, benB]))).toEqual({
      initiator: { eligible: false, failedRules: ['WEEKLY_LIMIT'] },
      counterparty: { eligible: true, failedRules: [] },
      ready: false,
    });
  });

  it('MIN_REST when a kept shift ends less than minRestMin before the incoming shift', () => {
    // Kept night Fri 23:00–Sat 07:00 is back-to-back with X (X is outgoing and removed anyway).
    // Incoming Y starts Sat 17:00: gap 07:00–17:00 = 600 min < 660.
    // N starts Friday, so Saturday's daily total is just Y (360 min).
    const night = sh('N', '2026-11-13T23:00', '2026-11-14T07:00');
    expect(checkTradeSide(annaSide({}, [X, night])).failedRules).toEqual(['MIN_REST']);
  });

  it('autumn DST (25 Oct 2026): a 22:00–06:00 overnight incoming shift is 9 real hours', () => {
    // Clocks go 03:00 -> 02:00: Sat 22:00–Sun 06:00 local = 540 min, counted on Saturday.
    // X is removed and no other shifts exist, so the day total is just the incoming shift.
    const night = sh('N', '2026-10-24T22:00', '2026-10-25T06:00');
    const side = (maxDailyMin: number): TradeSide => ({
      ctx: ctx(person('anna'), [X], { org: { ...org, maxDailyMin } }),
      outgoingShiftId: 'X',
      incoming: target(night, 'ben'),
    });
    expect(checkTradeSide(side(540))).toEqual({ eligible: true, failedRules: [] });
    expect(checkTradeSide(side(480)).failedRules).toEqual(['DAILY_LIMIT']);
  });

  it('adjacent shifts do not overlap: only MIN_REST applies unless minRestMin is 0', () => {
    // Kept Sat 14:00–17:00 ends exactly when incoming Y starts (half-open: no OVERLAP).
    // Daily: 180 + 360 = 540 <= 600. Gap is 0 min < 660.
    const adjacent = sh('K', '2026-11-14T14:00', '2026-11-14T17:00');
    const noRest = { org: { ...org, minRestMin: 0 } };
    expect(checkTradeSide(annaSide(noRest, [X, adjacent]))).toEqual({
      eligible: true,
      failedRules: [],
    });
    expect(checkTradeSide(annaSide({}, [X, adjacent])).failedRules).toEqual(['MIN_REST']);
  });
});

describe('rankTradeOptions', () => {
  const out = { startAt: at('2026-11-13T17:00'), endAt: at('2026-11-13T23:00') };
  const opt = (
    id: string,
    a: string,
    b: string,
    my: Preference = 'NEUTRAL',
    their: Preference = 'NEUTRAL',
  ) => ({
    incoming: sh(id, a, b),
    myPreference: my,
    theirPreference: their,
  });

  it('orders by hour difference, then preference, then same day, then proximity, then id', () => {
    const ranked = rankTradeOptions(
      out,
      [
        opt('long', '2026-11-14T13:00', '2026-11-14T23:00'), // +4h
        opt('far', '2026-11-20T17:00', '2026-11-20T23:00'),
        opt('near', '2026-11-14T17:00', '2026-11-14T23:00'),
        opt('sameday', '2026-11-13T10:00', '2026-11-13T16:00'),
        opt('liked', '2026-11-19T17:00', '2026-11-19T23:00', 'PREFERRED'),
        opt('b-tie', '2026-11-16T17:00', '2026-11-16T23:00'),
        opt('a-tie', '2026-11-10T17:00', '2026-11-10T23:00'),
      ],
      TZ,
    );
    expect(ranked.map((r) => r.incoming.id)).toEqual([
      'liked',
      'sameday',
      'near',
      'a-tie',
      'b-tie',
      'far',
      'long',
    ]);
  });

  it('explains each option without pay or tip data', () => {
    const [r] = rankTradeOptions(
      out,
      [opt('long', '2026-11-14T13:00', '2026-11-14T23:00', 'AVOID', 'PREFERRED')],
      TZ,
    );
    expect(r.reasons).toEqual({
      hoursDeltaMin: 240,
      myPreference: 'AVOID',
      sameDay: false,
    });
  });
});
