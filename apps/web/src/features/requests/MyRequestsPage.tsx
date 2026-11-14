import { useQuery } from '@tanstack/react-query';
import { Inbox, ShieldCheck } from 'lucide-react';
import type { OfferSummaryDto, TradeDto } from '@shiftswap/shared';
import { useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Feedback } from '../../components/Feedback';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { EmptyState } from '../../components/ui/empty-state';
import { PageHeader } from '../../components/ui/page-header';
import { apiFetch } from '../../lib/api';
import { formatShiftTime } from '../../lib/format';
import { orgApi, useOrg } from '../org/useOrg';
import { useOfferMutation } from '../org/useOfferMutation';
import { TradeActions } from '../trades/TradeActions';
import { TradeStatusBadge } from '../trades/TradeStatusBadge';
import {
  canTryAgain,
  needsViewerAnswer,
  otherParty,
  statusSentence,
  tradeResponsibility,
  viewerSides,
} from '../trades/trade-copy';
import {
  ACTIVE_TRADE_STATUSES,
  useMyTrades,
  useTradeMutation,
  type TradeAction,
} from '../trades/useTrades';
import { giveAwayView, takeView, type RequestView } from './request-copy';

const LINK = 'font-medium text-accent underline underline-offset-2';
const TAP_LINK = `inline-flex min-h-11 items-center ${LINK}`;

/** One request of any kind, already sorted into a section. */
type Item =
  | { key: string; kind: 'trade'; trade: TradeDto }
  | { key: string; kind: 'giveAway' | 'take'; offer: OfferSummaryDto; view: RequestView };

function Card({
  title,
  badge,
  children,
}: {
  title: ReactNode;
  badge: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="flex flex-col gap-3 rounded-card border border-line bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h3 className="text-base font-semibold">{title}</h3>
        {badge}
      </div>
      {children}
    </li>
  );
}

/** Status sentence plus the line that answers "do I still have to work this shift?". */
function Standing({
  sentence,
  responsibility,
}: {
  sentence: string;
  responsibility: string | null;
}) {
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <p className="text-fg-soft">{sentence}</p>
      {responsibility && (
        <p className="flex items-start gap-2 font-medium">
          <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted" />
          <span>{responsibility}</span>
        </p>
      )}
    </div>
  );
}

function ShiftLine({
  label,
  shift,
}: {
  label: string;
  shift: { startAt: string; endAt: string; location: string | null };
}) {
  const org = useOrg();
  return (
    <div className="rounded-2xl border border-line bg-well px-4 py-3">
      <dt className="text-xs font-semibold tracking-wider text-muted uppercase">{label}</dt>
      <dd className="mt-1 font-semibold tabular-nums">
        {formatShiftTime(shift.startAt, shift.endAt, org.timezone)}
      </dd>
      <dd className="text-muted">{shift.location ?? 'No location'}</dd>
    </div>
  );
}

function TradeCard({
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
  // Only an approved exchange has moved the shifts.
  const done = trade.status === 'APPROVED';
  return (
    <Card
      title={
        <Link to={`/orgs/${org.organizationId}/me/trades/${trade.id}`} className={TAP_LINK}>
          Exchange with {other}
        </Link>
      }
      badge={
        <TradeStatusBadge
          status={trade.status}
          needsYou={needsViewerAnswer(trade, org.membershipId)}
        />
      }
    >
      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
        <ShiftLine label={done ? 'You gave' : 'You give'} shift={give} />
        <ShiftLine label={done ? 'You got' : 'You get'} shift={get} />
      </dl>
      <Standing
        sentence={statusSentence(trade, org.membershipId)}
        responsibility={tradeResponsibility(trade, org.membershipId)}
      />
      <TradeActions trade={trade} busy={busy} onAct={onAct} />
      {canTryAgain(trade, org.membershipId) && (
        <Link to={`/orgs/${org.organizationId}/me/shifts`} className={TAP_LINK}>
          Choose another option in My shifts
        </Link>
      )}
    </Card>
  );
}

function OfferCard({
  title,
  label,
  offer,
  view,
  action,
}: {
  title: string;
  label: string;
  offer: OfferSummaryDto;
  view: RequestView;
  action?: ReactNode;
}) {
  return (
    <Card
      title={title}
      badge={
        <Badge tone={view.badge.tone}>
          <span aria-hidden="true">{view.badge.symbol}</span>
          {view.badge.label}
        </Badge>
      }
    >
      <dl className="text-sm">
        <ShiftLine label={label} shift={offer.shift} />
      </dl>
      <Standing sentence={view.sentence} responsibility={view.responsibility} />
      {action}
    </Card>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode[] }) {
  if (children.length === 0) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2
        id={id}
        className="flex items-center gap-2 text-sm font-semibold tracking-wider text-muted uppercase"
      >
        {title}
        <span
          aria-hidden="true"
          className="rounded-full bg-raised px-2 py-0.5 text-xs tracking-normal text-fg-soft"
        >
          {children.length}
        </span>
      </h2>
      <ul className="flex flex-col gap-3">{children}</ul>
    </section>
  );
}

/**
 * Everything the employee asked for or was asked, in one place: exchanges, give-aways and
 * requests to take a shift. Each card says what was requested, where it stands, who acts next
 * and whether the shift is still theirs. All writes go through the existing trade and offer
 * endpoints; this page only composes them.
 */
export function MyRequestsPage() {
  const org = useOrg();
  const base = `/orgs/${org.organizationId}`;
  const trades = useMyTrades();
  const offers = useQuery({
    queryKey: ['offers', org.organizationId, 'mine'],
    queryFn: () => apiFetch<OfferSummaryDto[]>(orgApi(org, '/offers?scope=mine')),
  });
  const feedbackRef = useRef<HTMLDivElement>(null);
  // An action moves its card to another section; keep focus on the result.
  const focusFeedback = () => feedbackRef.current?.focus();
  const trade = useTradeMutation(focusFeedback);
  const offer = useOfferMutation();
  // Two write hooks, one feedback line: show the one that ran last.
  const [last, setLast] = useState<'trade' | 'offer'>('trade');
  const feedback = last === 'trade' ? trade : offer;
  const busy = trade.mutation.isPending || offer.mutation.isPending;

  const act = (t: TradeDto, action: TradeAction) => {
    setLast('trade');
    trade.act(t, action);
  };
  const runOffer = (method: 'POST' | 'DELETE', path: string, notice: string, body?: unknown) => {
    setLast('offer');
    offer.mutation.mutate(
      { method, path: orgApi(org, path), body, notice },
      { onSuccess: focusFeedback },
    );
  };

  const needsAnswer: Item[] = [];
  const inProgress: Item[] = [];
  const finished: Item[] = [];
  for (const t of trades.data ?? []) {
    const item: Item = { key: `trade-${t.id}`, kind: 'trade', trade: t };
    if (needsViewerAnswer(t, org.membershipId)) needsAnswer.push(item);
    else if (ACTIVE_TRADE_STATUSES.has(t.status)) inProgress.push(item);
    else finished.push(item);
  }
  for (const o of offers.data ?? []) {
    // scope=mine returns my give-aways and the offers I asked to take.
    const kind = o.originalOwnerMembershipId === org.membershipId ? 'giveAway' : 'take';
    const view =
      kind === 'giveAway' ? giveAwayView(o, org.membershipId) : takeView(o, org.membershipId);
    (view.active ? inProgress : finished).push({ key: `offer-${o.id}`, kind, offer: o, view });
  }

  const render = (item: Item) => {
    if (item.kind === 'trade')
      return <TradeCard key={item.key} trade={item.trade} busy={busy} onAct={act} />;
    const { offer: o, view } = item;
    const when = formatShiftTime(o.shift.startAt, o.shift.endAt, org.timezone);
    if (item.kind === 'giveAway') {
      return (
        <OfferCard
          key={item.key}
          title="Giving a shift away"
          label="Your shift"
          offer={o}
          view={view}
          action={
            view.active && (
              <Button
                variant="outline"
                className="w-full sm:w-auto sm:self-start"
                disabled={busy}
                aria-label={`Withdraw give-away of ${when}`}
                onClick={() =>
                  runOffer(
                    'POST',
                    `/offers/${o.id}/cancel`,
                    'Give-away withdrawn. The shift stays yours.',
                    {
                      version: o.version,
                    },
                  )
                }
              >
                Withdraw give-away
              </Button>
            )
          }
        />
      );
    }
    return (
      <OfferCard
        key={item.key}
        title={
          o.kind === 'OPEN_SHIFT'
            ? 'Taking an open shift'
            : `Taking a shift from ${o.originalOwnerName ?? 'a colleague'}`
        }
        label="Shift"
        offer={o}
        view={view}
        action={
          view.active && (
            <Button
              variant="outline"
              className="w-full sm:w-auto sm:self-start"
              disabled={busy}
              aria-label={`Withdraw request for ${when}`}
              onClick={() =>
                runOffer('DELETE', `/offers/${o.id}/acceptances/me`, 'Request withdrawn.')
              }
            >
              Withdraw request
            </Button>
          )
        }
      />
    );
  };

  const loaded = trades.data !== undefined && offers.data !== undefined;
  const empty = loaded && needsAnswer.length + inProgress.length + finished.length === 0;
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <PageHeader
        id="my-requests-heading"
        title="My requests"
        description="Exchanges, give-aways and extra shifts you asked for. Your schedule only changes once a request is approved."
      />
      <Feedback
        error={feedback.error}
        notice={feedback.notice}
        containerRef={feedbackRef}
        collapse
      />
      {(trades.isPending || offers.isPending) && <p>Loading…</p>}
      {trades.isError && <p role="alert">Could not load your exchanges. Please try again.</p>}
      {offers.isError && (
        <p role="alert">Could not load your give-aways and shift requests. Please try again.</p>
      )}
      {empty && (
        <EmptyState icon={Inbox} title="You have no requests.">
          <p className="text-sm text-muted">
            To change a shift, open{' '}
            <Link to={`${base}/me/shifts`} className={TAP_LINK}>
              My shifts
            </Link>
            . To work more, see{' '}
            <Link to={`${base}/offers`} className={TAP_LINK}>
              Find extra shifts
            </Link>
            .
          </p>
        </EmptyState>
      )}
      <Section id="requests-needs-answer" title="Needs your answer">
        {needsAnswer.map(render)}
      </Section>
      <Section id="requests-in-progress" title="In progress">
        {inProgress.map(render)}
      </Section>
      <Section id="requests-finished" title="Finished">
        {finished.map(render)}
      </Section>
    </div>
  );
}
