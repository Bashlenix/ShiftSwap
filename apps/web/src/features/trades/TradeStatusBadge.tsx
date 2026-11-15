import type { TradeStatus } from '@shiftswap/shared';
import { Badge } from '../../components/ui/badge';
import { TRADE_BADGES } from './trade-copy';

/**
 * Status as text plus a symbol; colour is only reinforcement. `needsYou`: the viewer is the
 * colleague everyone is waiting for, so "Awaiting coworker" would point at the wrong person.
 */
export function TradeStatusBadge({
  status,
  needsYou = false,
}: {
  status: TradeStatus;
  needsYou?: boolean;
}) {
  const badge = TRADE_BADGES[status];
  return (
    <Badge tone={badge.tone}>
      <span aria-hidden="true">{badge.symbol}</span>
      {needsYou ? 'Needs your answer' : badge.label}
    </Badge>
  );
}
