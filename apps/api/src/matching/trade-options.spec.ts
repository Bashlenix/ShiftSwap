import type { Preference } from '@shiftswap/shared';
import { DateTime } from 'luxon';
import type { LoadedCandidate } from './eligibility-loader';
import { selectTradeOptions, type TradeOptionCandidate } from './trade-options';
import type { Candidate, EligibilityContext, ScheduledShift, TargetShift } from './types';

const TZ = 'Europe/Berlin';
const at = (s: string) => DateTime.fromISO(s, { zone: TZ }).toJSDate();
const sh = (id: string, a: string, b: string): ScheduledShift => ({
  id,
  startAt: at(a),
  endAt: at(b),
});
const person = (id: string, over: Partial<Candidate> = {}): Candidate => ({
  id,
  status: 'ACTIVE',
  hasLogin: true,
  skillIds: [],
  weeklyLimitMin: null,
  ...over,
});
const loaded = (
  c: Candidate,
  shifts: ScheduledShift[],
  over: Partial<EligibilityContext> = {},
): LoadedCandidate => ({
  ctx: {
    org: { timezone: TZ, defaultWeeklyLimitMin: 2400, minRestMin: 660, maxDailyMin: 600 },
    candidate: c,
    candidateShifts: shifts,
    unavailability: [],
    ...over,
  },
  swapsLast30Days: 0,
  weeklyMinutes: 0,
  preference: 'NEUTRAL',
  preferences: [],
});

const MINE = sh('mine', '2026-11-10T10:00', '2026-11-10T14:00'); // 4 h
const mine: TargetShift = { ...MINE, requiredSkillIds: [], assignedMembershipId: 'me' };
const me = () => loaded(person('me'), [MINE]);

/** A colleague's shift owned by `owner`, with the owner's context holding just that shift. */
function cand(
  id: string,
  a: string,
  b: string,
  over: { owner?: LoadedCandidate | null; ownerId?: string; ownerInterested?: boolean } = {},
): TradeOptionCandidate {
  const ownerId = over.ownerId ?? `o-${id}`;
  const s = sh(id, a, b);
  return {
    shift: { ...s, requiredSkillIds: [], assignedMembershipId: ownerId, location: null },
    ownerMembershipId: ownerId,
    ownerName: `Owner ${id}`,
    owner: over.owner === null ? undefined : (over.owner ?? loaded(person(ownerId), [s])),
    ownerInterested: over.ownerInterested ?? false,
  };
}
/** The owner's view of the caller's shift (the target), e.g. PREFERRED or AVOID. */
const withPref = (l: LoadedCandidate, preference: Preference): LoadedCandidate => ({
  ...l,
  preference,
});
const idsOf = (r: ReturnType<typeof selectTradeOptions>) => r.map((x) => x.candidate.shift.id);

describe('selectTradeOptions', () => {
  it('returns nothing when the caller context is missing', () => {
    expect(
      selectTradeOptions(undefined, mine, [cand('a', '2026-11-12T10:00', '2026-11-12T14:00')], TZ),
    ).toEqual([]);
  });

  it('skips a candidate whose owner was not loaded', () => {
    const r = selectTradeOptions(
      me(),
      mine,
      [cand('a', '2026-11-12T10:00', '2026-11-12T14:00', { owner: null })],
      TZ,
    );
    expect(r).toEqual([]);
  });

  it('drops an option when the caller side fails (overlap with the caller’s other shift)', () => {
    const other = sh('other', '2026-11-12T12:00', '2026-11-12T16:00');
    const m = loaded(person('me'), [MINE, other]);
    const r = selectTradeOptions(
      m,
      mine,
      [
        cand('bad', '2026-11-12T10:00', '2026-11-12T14:00'),
        cand('ok', '2026-11-13T10:00', '2026-11-13T14:00'),
      ],
      TZ,
    );
    expect(idsOf(r)).toEqual(['ok']);
  });

  it('drops an option when the owner side fails (owner has no login, owner unavailable)', () => {
    const s1 = sh('nologin', '2026-11-12T10:00', '2026-11-12T14:00');
    const s2 = sh('unav', '2026-11-13T10:00', '2026-11-13T14:00');
    const unav = {
      startAt: MINE.startAt,
      endAt: MINE.endAt,
    };
    const r = selectTradeOptions(
      me(),
      mine,
      [
        cand('nologin', '2026-11-12T10:00', '2026-11-12T14:00', {
          owner: loaded(person('o1', { hasLogin: false }), [s1]),
        }),
        cand('unav', '2026-11-13T10:00', '2026-11-13T14:00', {
          owner: loaded(person('o2'), [s2], { unavailability: [unav] }),
        }),
        cand('ok', '2026-11-14T10:00', '2026-11-14T14:00'),
      ],
      TZ,
    );
    expect(idsOf(r)).toEqual(['ok']);
  });

  it('ranks a mutually preferred option above a closer-duration option the coworker avoids', () => {
    const pa = sh('pref', '2026-11-12T10:00', '2026-11-12T16:00'); // +2 h
    const aa = sh('avoid', '2026-11-11T10:00', '2026-11-11T14:00'); // +0 h
    const r = selectTradeOptions(
      me(),
      mine,
      [
        cand('avoid', '2026-11-11T10:00', '2026-11-11T14:00', {
          owner: withPref(loaded(person('o-avoid'), [aa]), 'AVOID'),
        }),
        cand('pref', '2026-11-12T10:00', '2026-11-12T16:00', {
          owner: withPref(loaded(person('o-pref'), [pa]), 'PREFERRED'),
        }),
      ],
      TZ,
    );
    expect(idsOf(r)).toEqual(['pref', 'avoid']);
    expect(r[0].score.total).toBe(60);
    expect(r[1].score.total).toBe(47);
  });

  it('an opted-in shift outranks an otherwise identical one and is MUTUAL_INTEREST', () => {
    const r = selectTradeOptions(
      me(),
      mine,
      [
        cand('a-plain', '2026-11-11T10:00', '2026-11-11T14:00'),
        cand('z-opted', '2026-11-09T10:00', '2026-11-09T14:00', { ownerInterested: true }),
      ],
      TZ,
    );
    expect(idsOf(r)).toEqual(['z-opted', 'a-plain']);
    expect(r.map((x) => x.score.matchType)).toEqual(['MUTUAL_INTEREST', 'POTENTIAL']);
    expect(r[0].score.reasons[0]).toBe('COWORKER_INTERESTED');
  });

  it('an ineligible opted-in, mutually preferred option is still dropped (score never overrides eligibility)', () => {
    const s = sh('x', '2026-11-11T10:00', '2026-11-11T14:00');
    const r = selectTradeOptions(
      me(),
      mine,
      [
        cand('x', '2026-11-11T10:00', '2026-11-11T14:00', {
          ownerInterested: true,
          owner: withPref(loaded(person('o-x', { hasLogin: false }), [s]), 'PREFERRED'),
        }),
      ],
      TZ,
    );
    expect(r).toEqual([]);
  });

  it('returns [] when nothing is eligible', () => {
    const s = sh('x', '2026-11-11T10:00', '2026-11-11T14:00');
    const r = selectTradeOptions(
      me(),
      mine,
      [
        cand('x', '2026-11-11T10:00', '2026-11-11T14:00', {
          owner: loaded(person('o-x', { status: 'DEACTIVATED' }), [s]),
        }),
      ],
      TZ,
    );
    expect(r).toEqual([]);
  });

  it('returns different durations, the closer one first when preferences are equal', () => {
    const r = selectTradeOptions(
      me(),
      mine,
      [
        cand('early-long', '2026-11-11T10:00', '2026-11-11T16:00'), // +2 h
        cand('late-same', '2026-11-13T10:00', '2026-11-13T14:00'), // +0 h
      ],
      TZ,
    );
    expect(idsOf(r)).toEqual(['late-same', 'early-long']);
    expect(r.map((x) => x.score.durationDeltaMin)).toEqual([0, 120]);
  });

  it('DST night: durationDeltaMin uses real minutes (01:00-05:00 on 2026-03-29 is 180)', () => {
    const outgoing = sh('mine', '2026-03-28T10:00', '2026-03-28T14:00'); // 240 min
    const target: TargetShift = { ...outgoing, requiredSkillIds: [], assignedMembershipId: 'me' };
    const r = selectTradeOptions(
      loaded(person('me'), [outgoing]),
      target,
      [cand('dst', '2026-03-29T01:00', '2026-03-29T05:00')],
      TZ,
    );
    expect(idsOf(r)).toEqual(['dst']);
    expect(r[0].score.durationDeltaMin).toBe(-60);
  });

  it('breaks full ties by closeness of start, then shift id, whatever the input order', () => {
    // Same hours (+0), both different days; closer start wins.
    const near = cand('zzz-near', '2026-11-11T10:00', '2026-11-11T14:00');
    const far = cand('aaa-far', '2026-11-14T10:00', '2026-11-14T14:00');
    expect(idsOf(selectTradeOptions(me(), mine, [far, near], TZ))).toEqual(['zzz-near', 'aaa-far']);
    // Same start distance (one day before, one day after): shift id decides.
    const before = cand('b-id', '2026-11-09T10:00', '2026-11-09T14:00');
    const after = cand('a-id', '2026-11-11T10:00', '2026-11-11T14:00');
    expect(idsOf(selectTradeOptions(me(), mine, [before, after], TZ))).toEqual(['a-id', 'b-id']);
    expect(idsOf(selectTradeOptions(me(), mine, [after, before], TZ))).toEqual(['a-id', 'b-id']);
  });

  it('wires each side’s preferences to the right shift: incoming vs. outgoing', () => {
    // Me: AVOID my own Tue morning/afternoon shift, PREFER the incoming Wed afternoon one.
    // Owner: AVOID their own Wed afternoon shift, NEUTRAL about mine (Tue).
    const theirShift = sh('x', '2026-11-11T12:00', '2026-11-11T16:00'); // Wed, 4 h
    const meCtx: LoadedCandidate = {
      ...me(),
      // The loader derives `preference` (my shift) from `preferences`; keep them in agreement.
      preference: 'AVOID',
      preferences: [
        { weekday: 1, slot: 'MORNING', value: 'AVOID' },
        { weekday: 2, slot: 'AFTERNOON', value: 'PREFERRED' },
      ],
    };
    const owner: LoadedCandidate = {
      ...loaded(person('o-x'), [theirShift]),
      preferences: [{ weekday: 2, slot: 'AFTERNOON', value: 'AVOID' }],
    };
    const r = selectTradeOptions(
      meCtx,
      mine,
      [cand('x', '2026-11-11T12:00', '2026-11-11T16:00', { owner })],
      TZ,
    );
    expect(r).toHaveLength(1);
    expect(r[0].score.reasons).toContain('PREFERRED_TIME');
    expect(r[0].score.reasons).not.toContain('AVOID_TIME');
    // mine: PREFERRED incoming (15) + better than AVOID outgoing (10); theirs: NEUTRAL incoming
    // (8) + better than their AVOID outgoing (10); no one-sided penalty.
    expect(r[0].score.breakdown).toMatchObject({ mine: 25, theirs: 18, penalty: 0 });
  });

  it('returns at most 8', () => {
    const many = Array.from({ length: 12 }, (_, i) => {
      const d = String(11 + i).padStart(2, '0');
      return cand(`c${d}`, `2026-11-${d}T10:00`, `2026-11-${d}T14:00`);
    }).filter((c) => c.shift.id !== 'c10');
    const r = selectTradeOptions(me(), mine, many, TZ);
    expect(r).toHaveLength(8);
    expect(idsOf(r)).toEqual(['c11', 'c12', 'c13', 'c14', 'c15', 'c16', 'c17', 'c18']);
  });
});
