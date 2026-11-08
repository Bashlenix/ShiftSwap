import { ACTIVE_TRADE_STATUSES, type TradeStatus } from '@shiftswap/shared';
import { InvalidTransitionError } from '../offers/offer-state';

/** Initial state on creation. */
export const TRADE_INITIAL_STATUS: TradeStatus = 'PROPOSED';

const TRADE_TRANSITIONS: Partial<Record<TradeStatus, readonly TradeStatus[]>> = {
  PROPOSED: ['PENDING_MANAGER_APPROVAL', 'DECLINED', 'CANCELLED', 'EXPIRED', 'INVALIDATED'],
  // DECLINED from PENDING: the counterparty withdraws the consent they gave.
  PENDING_MANAGER_APPROVAL: [
    'APPROVED',
    'REJECTED',
    'DECLINED',
    'CANCELLED',
    'EXPIRED',
    'INVALIDATED',
  ],
};

export function assertTradeTransition(from: TradeStatus, to: TradeStatus): void {
  if (!TRADE_TRANSITIONS[from]?.includes(to)) {
    throw new InvalidTransitionError(`Invalid trade transition: ${from} -> ${to}`);
  }
}

/** True while the trade still holds its two shifts. */
export function isActiveTrade(status: TradeStatus): boolean {
  return (ACTIVE_TRADE_STATUSES as readonly TradeStatus[]).includes(status);
}
