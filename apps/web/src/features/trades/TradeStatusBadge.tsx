import type { TradeStatus } from '@shiftswap/shared';
import { Badge } from '../../components/ui/badge';
import { TRADE_BADGES } from './trade-copy';

/** Status as text plus a symbol; colour is only reinforcement. */
export function TradeStatusBadge({ status }: { status: TradeStatus }) {
  const badge = TRADE_BADGES[status];
  return (
    <Badge tone={badge.tone}>
      <span aria-hidden="true">{badge.symbol}</span>
      {badge.label}
    </Badge>
  );
}
