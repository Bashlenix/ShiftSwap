import type { TradeOptionReasons } from '@shiftswap/shared';
import type { LoadedCandidate } from './eligibility-loader';
import { preferenceForShift } from './preference';
import { checkTrade, rankTradeOptions } from './trade';
import type { TargetShift } from './types';

/** A colleague's shift the caller could take, with the owner's name and loaded context. */
export interface TradeOptionCandidate {
  shift: TargetShift & { location: string | null };
  ownerMembershipId: string;
  ownerName: string;
  /** The owner's context loaded for the CALLER's shift as target; undefined = not loaded. */
  owner: LoadedCandidate | undefined;
}

const TRADE_OPTIONS_LIMIT = 8;

/**
 * Pure selection for "what could I swap my shift for": keeps candidates where BOTH final
 * schedules pass `checkTrade` (which also rejects inactive owners and owners without a login),
 * ranks them with `rankTradeOptions` and returns at most 8 as `{ candidate, reasons }`. The
 * caller loads `me` and each `owner` once, in bulk; a context the loader did not return (an
 * inactive member) cannot be checked, so it is skipped. Their preference only feeds the ranking.
 */
export function selectTradeOptions(
  me: LoadedCandidate | undefined,
  mine: TargetShift,
  candidates: TradeOptionCandidate[],
  tz: string,
): { candidate: TradeOptionCandidate; reasons: TradeOptionReasons }[] {
  if (!me) return [];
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
        incoming: { id: shift.id, startAt: shift.startAt, endAt: shift.endAt },
        myPreference: preferenceForShift(me.preferences, shift, tz),
        theirPreference: owner.preference,
        candidate,
      },
    ];
  });
  return rankTradeOptions(mine, eligible, tz)
    .slice(0, TRADE_OPTIONS_LIMIT)
    .map(({ candidate, reasons }) => ({ candidate, reasons }));
}
