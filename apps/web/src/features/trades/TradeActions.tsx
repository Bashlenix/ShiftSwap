import type { TradeDto } from '@shiftswap/shared';
import { Button } from '../../components/ui/button';
import { useOrg } from '../org/useOrg';
import { isCounterparty, otherParty } from './trade-copy';
import { ACTIVE_TRADE_STATUSES, type TradeAction } from './useTrades';

/**
 * Buttons the viewer may press: the counterparty decides a PROPOSED trade and can withdraw their
 * agreement while it waits for a manager (a decline); the initiator can withdraw while it is
 * still active. Names are spelled out for screen readers.
 */
export function TradeActions({
  trade,
  busy,
  onAct,
}: {
  trade: TradeDto;
  busy: boolean;
  onAct: (trade: TradeDto, action: TradeAction) => void;
}) {
  const org = useOrg();
  const other = otherParty(trade, org.membershipId);
  const counterparty = isCounterparty(trade, org.membershipId);
  const decides = trade.status === 'PROPOSED' && counterparty;
  const canWithdrawConsent = trade.status === 'PENDING_MANAGER_APPROVAL' && counterparty;
  const canWithdraw =
    trade.initiatorMembershipId === org.membershipId && ACTIVE_TRADE_STATUSES.has(trade.status);
  if (!decides && !canWithdrawConsent && !canWithdraw) return null;
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      {decides && (
        <>
          <Button
            className="min-h-11"
            disabled={busy}
            aria-label={`Accept exchange with ${other}`}
            onClick={() => onAct(trade, 'accept')}
          >
            Accept
          </Button>
          <Button
            className="min-h-11"
            variant="outline"
            disabled={busy}
            aria-label={`Decline exchange with ${other}`}
            onClick={() => onAct(trade, 'decline')}
          >
            Decline
          </Button>
        </>
      )}
      {canWithdrawConsent && (
        <Button
          className="min-h-11"
          variant="outline"
          disabled={busy}
          aria-label={`Withdraw my agreement to the exchange with ${other}`}
          onClick={() => onAct(trade, 'decline')}
        >
          Withdraw my agreement
        </Button>
      )}
      {canWithdraw && (
        <Button
          className="min-h-11"
          variant="outline"
          disabled={busy}
          aria-label={`Withdraw exchange with ${other}`}
          onClick={() => onAct(trade, 'cancel')}
        >
          Withdraw
        </Button>
      )}
    </div>
  );
}
