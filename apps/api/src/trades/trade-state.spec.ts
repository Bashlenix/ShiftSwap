import { TRADE_STATUSES, type TradeStatus } from '@shiftswap/shared';
import { InvalidTransitionError } from '../offers/offer-state';
import { assertTradeTransition, isActiveTrade } from './trade-state';

const allowed = new Set([
  'PROPOSED:PENDING_MANAGER_APPROVAL',
  'PROPOSED:DECLINED',
  'PROPOSED:CANCELLED',
  'PROPOSED:EXPIRED',
  'PROPOSED:INVALIDATED',
  'PENDING_MANAGER_APPROVAL:APPROVED',
  'PENDING_MANAGER_APPROVAL:REJECTED',
  'PENDING_MANAGER_APPROVAL:DECLINED',
  'PENDING_MANAGER_APPROVAL:CANCELLED',
  'PENDING_MANAGER_APPROVAL:EXPIRED',
  'PENDING_MANAGER_APPROVAL:INVALIDATED',
]);
const TERMINAL: TradeStatus[] = [
  'APPROVED',
  'DECLINED',
  'CANCELLED',
  'REJECTED',
  'EXPIRED',
  'INVALIDATED',
];

describe('assertTradeTransition', () => {
  for (const from of TRADE_STATUSES)
    for (const to of TRADE_STATUSES) {
      const ok = allowed.has(`${from}:${to}`);
      it(`${from}->${to} ${ok ? 'passes' : 'throws'}`, () => {
        if (ok) expect(() => assertTradeTransition(from, to)).not.toThrow();
        else {
          expect(() => assertTradeTransition(from, to)).toThrow(InvalidTransitionError);
          try {
            assertTradeTransition(from, to);
          } catch (e) {
            expect((e as InvalidTransitionError).code).toBe('INVALID_TRANSITION');
          }
        }
      });
    }
  it('terminal states have no exits', () => {
    for (const from of TERMINAL)
      for (const to of TRADE_STATUSES)
        expect(() => assertTradeTransition(from, to)).toThrow(InvalidTransitionError);
  });
});

describe('isActiveTrade', () => {
  it('is true only for PROPOSED and PENDING_MANAGER_APPROVAL', () => {
    for (const s of TRADE_STATUSES)
      expect(isActiveTrade(s)).toBe(s === 'PROPOSED' || s === 'PENDING_MANAGER_APPROVAL');
  });
});
