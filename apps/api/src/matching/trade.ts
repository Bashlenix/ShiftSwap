import type { TradeCheck, TradeSideCheck } from '@shiftswap/shared';
import { checkEligibility } from './eligibility';
import type { EligibilityContext, TargetShift } from './types';

/**
 * Trade checks (ADR-29). A trade moves each person's outgoing shift to the other and their
 * incoming shift to them, so each person's FINAL schedule is validated: their current shifts
 * minus the outgoing one, plus the incoming one. All hard rules of `checkEligibility` apply.
 */
export interface TradeSide {
  /** The person's eligibility context (their current schedule around the incoming shift). */
  ctx: EligibilityContext;
  /** Id of the shift they give away; it is removed from their schedule before the check. */
  outgoingShiftId: string;
  /** The shift they receive. Its assignee is the other person, so IS_OWNER cannot fire. */
  incoming: TargetShift;
}

export function checkTradeSide(side: TradeSide): TradeSideCheck {
  const ctx: EligibilityContext = {
    ...side.ctx,
    candidateShifts: side.ctx.candidateShifts.filter((s) => s.id !== side.outgoingShiftId),
  };
  return checkEligibility(ctx, side.incoming);
}

export function checkTrade(initiator: TradeSide, counterparty: TradeSide): TradeCheck {
  const a = checkTradeSide(initiator);
  const b = checkTradeSide(counterparty);
  return { initiator: a, counterparty: b, ready: a.eligible && b.eligible };
}
