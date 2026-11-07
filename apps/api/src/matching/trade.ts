import type { Preference, TradeCheck, TradeOptionReasons, TradeSideCheck } from '@shiftswap/shared';
import { checkEligibility } from './eligibility';
import { durationMin, localDateKey } from './time';
import type { EligibilityContext, Interval, TargetShift } from './types';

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

/* ------------------------------------------------------------------ suggestions */

export interface TradeOptionInput {
  /** The colleague's shift the caller would receive. */
  incoming: Interval & { id: string };
  myPreference: Preference;
  theirPreference: Preference;
}

const PREF_POINTS: Record<Preference, number> = { PREFERRED: 1, NEUTRAL: 0, AVOID: -1 };

/**
 * Explanation for one already-eligible option. Deliberately not the give-away score: a trade is
 * judged on how close the hours are and whether both people like their new shift; pay, tips
 * and swap history are not inputs.
 */
export function tradeReasons(
  outgoing: Interval,
  option: TradeOptionInput,
  tz: string,
): TradeOptionReasons {
  return {
    hoursDeltaMin: durationMin(option.incoming) - durationMin(outgoing),
    myPreference: option.myPreference,
    sameDay: localDateKey(option.incoming.startAt, tz) === localDateKey(outgoing.startAt, tz),
  };
}

/**
 * Deterministic order: smallest hour difference, then combined preference (higher first),
 * then same day, then closest start to the outgoing shift, then shift id.
 */
export function rankTradeOptions<T extends TradeOptionInput>(
  outgoing: Interval,
  options: T[],
  tz: string,
): (T & { reasons: TradeOptionReasons })[] {
  return options
    .map((o) => ({ ...o, reasons: tradeReasons(outgoing, o, tz) }))
    .sort((a, b) => {
      const hours = Math.abs(a.reasons.hoursDeltaMin) - Math.abs(b.reasons.hoursDeltaMin);
      if (hours !== 0) return hours;
      const pref = (o: TradeOptionInput) =>
        PREF_POINTS[o.myPreference] + PREF_POINTS[o.theirPreference];
      const p = pref(b) - pref(a);
      if (p !== 0) return p;
      if (a.reasons.sameDay !== b.reasons.sameDay) return a.reasons.sameDay ? -1 : 1;
      const dist = (o: TradeOptionInput) =>
        Math.abs(o.incoming.startAt.getTime() - outgoing.startAt.getTime());
      const d = dist(a) - dist(b);
      if (d !== 0) return d;
      return a.incoming.id < b.incoming.id ? -1 : a.incoming.id > b.incoming.id ? 1 : 0;
    });
}
