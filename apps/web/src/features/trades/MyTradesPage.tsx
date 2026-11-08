import { ArrowLeftRight } from 'lucide-react';
import type { TradeDto } from '@shiftswap/shared';
import { useRef } from 'react';
import { Link } from 'react-router';
import { Feedback } from '../../components/Feedback';
import { EmptyState } from '../../components/ui/empty-state';
import { PageHeader } from '../../components/ui/page-header';
import { formatShiftTime } from '../../lib/format';
import { useOrg } from '../org/useOrg';
import {
  ACTIVE_TRADE_STATUSES,
  useMyTrades,
  useTradeMutation,
  type TradeAction,
} from './useTrades';
import { TradeActions } from './TradeActions';
import { TradeStatusBadge } from './TradeStatusBadge';
import { otherParty, statusSentence, viewerSides } from './trade-copy';

function TradeItem({
  trade,
  busy,
  onAct,
}: {
  trade: TradeDto;
  busy: boolean;
  onAct: (trade: TradeDto, action: TradeAction) => void;
}) {
  const org = useOrg();
  const { give, get } = viewerSides(trade, org.membershipId);
  const other = otherParty(trade, org.membershipId);
  return (
    <li className="flex flex-col gap-3 rounded-card border border-slate-200 bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to={`/orgs/${org.organizationId}/me/trades/${trade.id}`}
          className="inline-flex min-h-11 items-center font-medium text-brand-strong underline underline-offset-2"
        >
          Exchange with {other}
        </Link>
        <TradeStatusBadge status={trade.status} />
      </div>
      <dl className="grid grid-cols-1 gap-2 text-sm">
        <div>
          <dt className="text-muted">You give</dt>
          <dd>{formatShiftTime(give.startAt, give.endAt, org.timezone)}</dd>
          <dd className="text-muted">{give.location ?? 'No location'}</dd>
        </div>
        <div>
          <dt className="text-muted">You get</dt>
          <dd>{formatShiftTime(get.startAt, get.endAt, org.timezone)}</dd>
          <dd className="text-muted">{get.location ?? 'No location'}</dd>
        </div>
      </dl>
      <p className="text-sm text-slate-700">{statusSentence(trade, org.membershipId)}</p>
      <TradeActions trade={trade} busy={busy} onAct={onAct} />
    </li>
  );
}

function Section({
  id,
  title,
  trades,
  busy,
  onAct,
}: {
  id: string;
  title: string;
  trades: TradeDto[];
  busy: boolean;
  onAct: (trade: TradeDto, action: TradeAction) => void;
}) {
  if (trades.length === 0) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-lg font-semibold tracking-tight">
        {title}
      </h2>
      <ul className="flex flex-col gap-3">
        {trades.map((t) => (
          <TradeItem key={t.id} trade={t} busy={busy} onAct={onAct} />
        ))}
      </ul>
    </section>
  );
}

export function MyTradesPage() {
  const org = useOrg();
  const trades = useMyTrades();
  const feedbackRef = useRef<HTMLDivElement>(null);
  // Accept/Decline/Withdraw moves the item to another section; keep focus on the result.
  const { error, notice, mutation, act } = useTradeMutation(() => feedbackRef.current?.focus());
  const all = trades.data ?? [];
  const mine = (t: TradeDto) => t.initiatorMembershipId === org.membershipId;
  const waiting = all.filter((t) => t.status === 'PROPOSED' && !mine(t));
  const sent = all.filter((t) => ACTIVE_TRADE_STATUSES.has(t.status) && mine(t));
  const withManager = all.filter((t) => t.status === 'PENDING_MANAGER_APPROVAL' && !mine(t));
  const history = all.filter((t) => !ACTIVE_TRADE_STATUSES.has(t.status));
  const busy = mutation.isPending;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        id="my-trades-heading"
        title="My trades"
        description="Shift exchanges with colleagues. Shifts only change once a manager approves."
      />
      <Feedback error={error} notice={notice} containerRef={feedbackRef} collapse />
      {trades.isPending && <p>Loading…</p>}
      {trades.isError && <p role="alert">Could not load your exchanges. Please try again.</p>}
      {trades.data?.length === 0 && (
        <EmptyState icon={ArrowLeftRight} title="You have no exchanges." />
      )}
      <Section
        id="trades-waiting"
        title="Waiting for you"
        trades={waiting}
        busy={busy}
        onAct={act}
      />
      <Section id="trades-sent" title="Sent" trades={sent} busy={busy} onAct={act} />
      <Section
        id="trades-manager"
        title="Waiting for a manager"
        trades={withManager}
        busy={busy}
        onAct={act}
      />
      <Section id="trades-history" title="History" trades={history} busy={busy} onAct={act} />
    </div>
  );
}
