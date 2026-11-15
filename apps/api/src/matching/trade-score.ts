import type { Preference, TradeMatchType, TradeReasonCode } from '@shiftswap/shared';
import { durationMin, localDateKey } from './time';
import type { Interval } from './types';

/**
 * Mutual scoring for shift exchanges. Only ever applied to options that already passed
 * `checkTrade`: a score never overrides eligibility. Inputs are the two shifts, both people's
 * time-of-day preferences and the owner's opt-in; swap history, popularity, performance, pay
 * and tips are deliberately not inputs.
 */
export const TRADE_WEIGHTS = {
  /** Per side, for the shift they would receive. */
  incoming: { PREFERRED: 15, NEUTRAL: 8, AVOID: 0 },
  /** Per side, incoming vs. the shift they give up. */
  change: { better: 10, same: 5, worse: 0 },
  /** One side gets a better shift while the other lands in a time they avoid. */
  oneSidedPenalty: 15,
  durationMax: 25,
  /** Duration points reach 0 at this difference. */
  durationZeroAtMin: 240,
  coworkerInterested: 15,
  closenessMax: 10,
  /** Closeness points reach 0 at this distance between starts. */
  closenessZeroAtDays: 14,
} as const; // maximum total 100

/** One person's view of an exchange: the time they would receive vs. the one they give up. */
export interface SidePreferences {
  incoming: Preference;
  outgoing: Preference;
}

export interface TradeScoreInput {
  outgoing: Interval; // caller's shift
  incoming: Interval & { id: string }; // coworker's shift
  mine: SidePreferences;
  theirs: SidePreferences; // theirs.incoming = their view of the caller's shift
  ownerInterested: boolean;
}

export interface TradeScore {
  total: number; // integer, >= 0
  breakdown: {
    mine: number;
    theirs: number;
    penalty: number;
    duration: number;
    interest: number;
    closeness: number;
  };
  matchType: TradeMatchType;
  reasons: TradeReasonCode[];
  durationDeltaMin: number;
}

const PREFERENCE_RANK: Record<Preference, number> = { AVOID: 0, NEUTRAL: 1, PREFERRED: 2 };
const DAY_MS = 86_400_000;

/** True when the shift this side receives is ranked above the one they give up. */
const isIncomingBetter = (s: SidePreferences): boolean =>
  PREFERENCE_RANK[s.incoming] > PREFERENCE_RANK[s.outgoing];

/** Points one side earns: what they receive, plus how it compares to what they give up. */
function sidePoints(s: SidePreferences): number {
  const w = TRADE_WEIGHTS;
  const rankDelta = PREFERENCE_RANK[s.incoming] - PREFERENCE_RANK[s.outgoing];
  return (
    w.incoming[s.incoming] +
    (rankDelta > 0 ? w.change.better : rankDelta === 0 ? w.change.same : w.change.worse)
  );
}

const improvesIntoAvoid = (a: SidePreferences, b: Pick<SidePreferences, 'incoming'>) =>
  isIncomingBetter(a) && b.incoming === 'AVOID';

export function scoreTradeOption(input: TradeScoreInput, tz: string): TradeScore {
  const w = TRADE_WEIGHTS;
  const { outgoing, incoming, mine, theirs, ownerInterested } = input;
  const durationDeltaMin = durationMin(incoming) - durationMin(outgoing);
  const startDiffMs = Math.abs(incoming.startAt.getTime() - outgoing.startAt.getTime());

  const breakdown = {
    mine: sidePoints(mine),
    theirs: sidePoints(theirs),
    penalty:
      improvesIntoAvoid(mine, theirs) || improvesIntoAvoid(theirs, mine) ? w.oneSidedPenalty : 0,
    duration: Math.round(
      w.durationMax * Math.max(0, 1 - Math.abs(durationDeltaMin) / w.durationZeroAtMin),
    ),
    interest: ownerInterested ? w.coworkerInterested : 0,
    closeness: Math.round(
      w.closenessMax * Math.max(0, 1 - startDiffMs / (w.closenessZeroAtDays * DAY_MS)),
    ),
  };
  const total = Math.max(
    0,
    breakdown.mine +
      breakdown.theirs -
      breakdown.penalty +
      breakdown.duration +
      breakdown.interest +
      breakdown.closeness,
  );

  const reasons: TradeReasonCode[] = [];
  if (ownerInterested) reasons.push('COWORKER_INTERESTED');
  if (mine.incoming === 'PREFERRED') reasons.push('PREFERRED_TIME');
  else if (isIncomingBetter(mine)) reasons.push('BETTER_FIT');
  if (durationDeltaMin === 0) reasons.push('SAME_DURATION');
  if (localDateKey(incoming.startAt, tz) === localDateKey(outgoing.startAt, tz)) {
    reasons.push('SAME_DAY');
  }
  reasons.push('SCHEDULES_COMPATIBLE');
  if (mine.incoming === 'AVOID') reasons.push('AVOID_TIME');

  return {
    total,
    breakdown,
    matchType: ownerInterested ? 'MUTUAL_INTEREST' : 'POTENTIAL',
    reasons,
    durationDeltaMin,
  };
}

/** Score desc, then closest start to the outgoing shift, then incoming shift id asc. New array. */
export function rankTradeOptions<T extends TradeScoreInput>(
  options: T[],
  tz: string,
): (T & { score: TradeScore })[] {
  const startDistanceMs = (o: TradeScoreInput) =>
    Math.abs(o.incoming.startAt.getTime() - o.outgoing.startAt.getTime());
  return options
    .map((o) => ({ ...o, score: scoreTradeOption(o, tz) }))
    .sort((a, b) => {
      if (a.score.total !== b.score.total) return b.score.total - a.score.total;
      const distanceDiff = startDistanceMs(a) - startDistanceMs(b);
      if (distanceDiff !== 0) return distanceDiff;
      return a.incoming.id < b.incoming.id ? -1 : a.incoming.id > b.incoming.id ? 1 : 0;
    });
}
