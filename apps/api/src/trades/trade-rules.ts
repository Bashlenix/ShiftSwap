import type { TradeCheck, TradeResolutionReason, TradeSideCheck } from '@shiftswap/shared';
import { DomainError } from '../common/domain-error';
import type { TradeRequest } from '../generated/prisma/client';
import type { LoadedCandidate } from '../matching/eligibility-loader';
import { checkTradeSide } from '../matching/trade';
import type { TargetShift } from '../matching/types';
import type { OrgContext } from '../tenancy/org-context.decorator';
import type { ShiftWithSkills } from './trade-views';

/*
 * Pure rules shared by the trade services: errors, who may act, whether both shifts are still
 * the ones agreed to, and the per-side eligibility result. No database access here.
 */

export const notFound = () => new DomainError('NOT_FOUND', 'Not found');
export const forbidden = (message: string) => new DomainError('FORBIDDEN', message);
export const expired = () => new DomainError('TRADE_EXPIRED', 'This exchange has expired');
export const conflict = (message: string) => new DomainError('TRADE_CONFLICT', message);
export const ineligible = (check: TradeCheck) =>
  new DomainError('TRADE_INELIGIBLE', 'This exchange breaks a scheduling rule', {
    initiator: check.initiator.failedRules,
    counterparty: check.counterparty.failedRules,
  });

export const isManager = (org: OrgContext) => org.accessLevel !== 'EMPLOYEE';

export function assertVersion(current: number, expected: number): void {
  if (current !== expected) {
    throw new DomainError('VERSION_CONFLICT', 'The exchange was changed by someone else', {
      currentVersion: current,
    });
  }
}

/** The person each party action belongs to. */
export type Party = 'initiator' | 'counterparty';

/**
 * Who may act: an uninvolved employee cannot see the trade at all (404, like GET /:id); a
 * manager or the other party can see it but may not take this party's action (403).
 */
export function assertParty(org: OrgContext, trade: TradeRequest, party: Party): void {
  const me = org.membershipId;
  const involved = me === trade.initiatorMembershipId || me === trade.counterpartyMembershipId;
  if (!involved && !isManager(org)) throw notFound();
  const owner =
    party === 'initiator' ? trade.initiatorMembershipId : trade.counterpartyMembershipId;
  if (me !== owner) {
    throw forbidden(
      party === 'initiator'
        ? 'Only the person who proposed the exchange can do this'
        : 'Only the person asked can answer this exchange',
    );
  }
}

/** The trade expires lead time before the earliest of the shifts it moves. */
export const tradeExpiresAt = (org: OrgContext, starts: Date[]): Date =>
  new Date(Math.min(...starts.map((d) => d.getTime())) - org.leadTimeMin * 60_000);

/**
 * The caller's own shift for a trade or suggestion: missing/deleted -> NOT_FOUND, someone else's
 * -> FORBIDDEN. The caller checks expiry and holds (offer / active trade) next, in that order.
 */
export function assertOwnShift<T extends { assignedMembershipId: string | null }>(
  org: OrgContext,
  shift: T | null | undefined,
): T {
  if (!shift) throw notFound();
  if (shift.assignedMembershipId !== org.membershipId) {
    throw forbidden('You can only offer your own shift in an exchange');
  }
  return shift;
}

export interface TradeParties {
  initiatorMembershipId: string;
  counterpartyMembershipId: string;
  initiatorShift: ShiftWithSkills;
  counterpartyShift: ShiftWithSkills;
}

/** Why the two shifts are no longer the ones both people agreed to. */
export type ShiftMismatch = Extract<TradeResolutionReason, 'SHIFT_CHANGED' | 'SHIFT_DELETED'>;

/**
 * The trade's parties when both shifts are still the ones both people agreed to (same version,
 * same owner, not deleted); otherwise why not. A deleted shift wins over any other change.
 */
export function matchParties(
  trade: TradeRequest,
  shifts: ShiftWithSkills[],
): { ok: true; parties: TradeParties } | { ok: false; reason: ShiftMismatch } {
  const x = shifts.find((s) => s.id === trade.initiatorShiftId);
  const y = shifts.find((s) => s.id === trade.counterpartyShiftId);
  if (!x || !y || x.deletedAt !== null || y.deletedAt !== null) {
    return { ok: false, reason: 'SHIFT_DELETED' };
  }
  const unchanged =
    x.version === trade.initiatorShiftVersion &&
    y.version === trade.counterpartyShiftVersion &&
    x.assignedMembershipId === trade.initiatorMembershipId &&
    y.assignedMembershipId === trade.counterpartyMembershipId;
  if (!unchanged) return { ok: false, reason: 'SHIFT_CHANGED' };
  return {
    ok: true,
    parties: {
      initiatorMembershipId: trade.initiatorMembershipId,
      counterpartyMembershipId: trade.counterpartyMembershipId,
      initiatorShift: x,
      counterpartyShift: y,
    },
  };
}

/** One side's result; a person the loader did not return (inactive, no login) is NOT_ACTIVE. */
export function toSideCheck(
  entry: LoadedCandidate | undefined,
  outgoingShiftId: string,
  incoming: TargetShift,
): TradeSideCheck {
  if (!entry) return { eligible: false, failedRules: ['NOT_ACTIVE'] };
  const r = checkTradeSide({ ctx: entry.ctx, outgoingShiftId, incoming });
  return { eligible: r.eligible, failedRules: [...r.failedRules] };
}
