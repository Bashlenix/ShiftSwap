import type { LoadedCandidate } from './eligibility-loader';
import { preferenceForShift } from './preference';
import { checkTrade } from './trade';
import { rankTradeOptions, type TradeScore } from './trade-score';
import type { TargetShift } from './types';

/** A colleague's shift the caller could take, with the owner's name and loaded context. */
export interface TradeOptionCandidate {
  shift: TargetShift & { location: string | null };
  ownerMembershipId: string;
  ownerName: string;
  /** The owner's context loaded for the CALLER's shift as target; undefined = not loaded. */
  owner: LoadedCandidate | undefined;
  /** The owner opted this shift in for exchange. */
  ownerInterested: boolean;
}

const TRADE_OPTIONS_LIMIT = 8;

/**
 * Pure selection for "what could I swap my shift for": keeps candidates where BOTH final
 * schedules pass `checkTrade` (which also rejects inactive owners and owners without a login),
 * scores them with `rankTradeOptions` (mutual score) and returns at most 8 as `{ candidate, score }`. The
 * caller loads `me` and each `owner` once, in bulk; a context the loader did not return (an
 * inactive member) cannot be checked, so it is skipped. Preferences and the opt-in only feed the score, never eligibility.
 */
export function selectTradeOptions(
  me: LoadedCandidate | undefined,
  mine: TargetShift,
  candidates: TradeOptionCandidate[],
  tz: string,
): { candidate: TradeOptionCandidate; score: TradeScore }[] {
  if (!me) return [];
  // The caller's own preference for the shift they give up: the same for every candidate.
  const myOutgoing = me.preference;
  const eligible = candidates.flatMap((candidate) => {
    const { owner, shift } = candidate;
    if (!owner) return [];
    const check = checkTrade(
      { ctx: me.ctx, outgoingShiftId: mine.id, incoming: shift },
      { ctx: owner.ctx, outgoingShiftId: shift.id, incoming: mine },
    );
    if (!check.ready) return [];
    return [
      {
        outgoing: mine,
        incoming: { id: shift.id, startAt: shift.startAt, endAt: shift.endAt },
        mine: {
          incoming: preferenceForShift(me.preferences, shift, tz),
          outgoing: myOutgoing,
        },
        theirs: {
          incoming: owner.preference,
          outgoing: preferenceForShift(owner.preferences, shift, tz),
        },
        ownerInterested: candidate.ownerInterested,
        candidate,
      },
    ];
  });
  return rankTradeOptions(eligible, tz)
    .slice(0, TRADE_OPTIONS_LIMIT)
    .map(({ candidate, score }) => ({ candidate, score }));
}
