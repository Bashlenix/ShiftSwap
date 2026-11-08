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
  over: { owner?: LoadedCandidate | null; ownerId?: string } = {},
): TradeOptionCandidate {
  const ownerId = over.ownerId ?? `o-${id}`;
  const s = sh(id, a, b);
  return {
    shift: { ...s, requiredSkillIds: [], assignedMembershipId: ownerId, location: null },
    ownerMembershipId: ownerId,
    ownerName: `Owner ${id}`,
    owner: over.owner === null ? undefined : (over.owner ?? loaded(person(ownerId), [s])),
  };
}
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

  it('orders by smaller hour difference first, not by start time', () => {
    const r = selectTradeOptions(
      me(),
      mine,
      [
        cand('early-long', '2026-11-11T10:00', '2026-11-11T16:00'), // +2 h, earlier
        cand('late-same', '2026-11-13T10:00', '2026-11-13T14:00'), // +0 h, later
      ],
      TZ,
    );
    expect(idsOf(r)).toEqual(['late-same', 'early-long']);
    expect(r.map((x) => x.reasons.hoursDeltaMin)).toEqual([0, 120]);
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
