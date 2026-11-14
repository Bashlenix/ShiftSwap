import type { OfferSummaryDto, TradeReviewDto } from '@shiftswap/shared';
import { CalendarClock } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Feedback } from '../../components/Feedback';
import { Button } from '../../components/ui/button';
import { EmptyState } from '../../components/ui/empty-state';
import { cn } from '../../lib/utils';
import { ruleLabels } from '../../lib/error-messages';
import { formatDateTime, formatShiftTime } from '../../lib/format';
import { useOrg } from '../org/useOrg';
import { TradeStatusBadge } from '../trades/TradeStatusBadge';
import { partiesLabel } from '../trades/trade-copy';
import { useReviewTrades, useTradeMutation, type TradeAction } from '../trades/useTrades';
import { useReviewOffers } from './useReviewOffers';

/** "Starting soon": open give-aways whose shift starts within this window. */
export const UNCOVERED_WINDOW_MS = 48 * 3_600_000;

type Act = (trade: TradeReviewDto, action: TradeAction) => void;

/**
 * Manager inbox for exceptions: exchanges ready to approve, blocked by the rules, waiting for
 * employees, and give-aways starting soon with nobody approved yet. Every decision is one click
 * by a manager; nothing here approves on its own.
 */
export function TradeReviewSection() {
  const trades = useReviewTrades();
  const offers = useReviewOffers();
  const feedbackRef = useRef<HTMLDivElement>(null);
  const focusFeedback = useRef(false);
  const { error, notice, mutation, act } = useTradeMutation();

  // The clicked card leaves its group after the refetch; announce the outcome here instead.
  useEffect(() => {
    if ((error || notice) && focusFeedback.current) {
      feedbackRef.current?.focus();
      focusFeedback.current = false;
    }
  }, [error, notice]);

  const onAct: Act = (trade, action) => {
    focusFeedback.current = true;
    act(trade, action);
  };
  const busy = mutation.isPending;
  // Expiry is applied lazily on the server, so a past-due trade can still be listed as active.
  // It must never be approvable here.
  const now = Date.now();
  const all = trades.data ?? [];
  const expired = all.filter((t) => Date.parse(t.expiresAt) <= now);
  const live = all.filter((t) => Date.parse(t.expiresAt) > now);
  const pending = live.filter((t) => t.status === 'PENDING_MANAGER_APPROVAL');
  const ready = pending.filter((t) => t.recheck.ready);
  const blocked = pending.filter((t) => !t.recheck.ready);
  const waiting = live.filter((t) => t.status === 'PROPOSED');

  const tradeGroup = (
    list: TradeReviewDto[],
    empty: string,
    render: (t: TradeReviewDto) => ReactNode,
  ) => {
    if (trades.isPending) return <p>Loading…</p>;
    if (trades.isError) return <p className="text-sm text-muted">Not available right now.</p>;
    if (list.length === 0)
      return (
        <p className="rounded-card border border-dashed border-line px-4 py-4 text-sm text-muted">
          {empty}
        </p>
      );
    return <ul className="flex flex-col gap-3">{list.map(render)}</ul>;
  };

  return (
    <div className="flex flex-col gap-6">
      <Feedback error={error} notice={notice} containerRef={feedbackRef} collapse />
      {trades.isError && (
        <p role="alert" className="text-sm text-danger">
          Could not load exchanges. Please try again.
        </p>
      )}
      {trades.data && (
        <dl className="grid grid-cols-3 gap-3">
          {(
            [
              ['Ready to approve', ready.length, 'text-success'],
              ['Blocked', blocked.length, 'text-warning'],
              ['Waiting for employees', waiting.length, 'text-fg'],
            ] as const
          ).map(([label, count, tone]) => (
            <div
              key={label}
              className="flex flex-col-reverse gap-1 rounded-card border border-line bg-surface p-4"
            >
              <dt className="text-xs text-muted sm:text-sm">{label}</dt>
              <dd className={cn('text-3xl font-semibold tabular-nums', tone)}>{count}</dd>
            </div>
          ))}
        </dl>
      )}
      <Group id="inbox-ready" title="Ready to approve">
        {tradeGroup(ready, 'No exchanges are waiting for your approval.', (t) => (
          <TradeCard key={t.id} trade={t}>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                className="min-h-11"
                disabled={busy}
                aria-label={`Approve exchange between ${partiesLabel(t)}`}
                onClick={() => onAct(t, 'approve')}
              >
                Approve
              </Button>
              <RejectButton trade={t} busy={busy} onAct={onAct} />
            </div>
          </TradeCard>
        ))}
      </Group>
      <Group id="inbox-blocked" title="Blocked">
        {tradeGroup(blocked, 'No exchanges are blocked.', (t) => (
          <TradeCard key={t.id} trade={t}>
            <BlockedReasons trade={t} />
            <div className="flex flex-col gap-2 sm:flex-row">
              <RejectButton trade={t} busy={busy} onAct={onAct} />
            </div>
          </TradeCard>
        ))}
      </Group>
      <Group id="inbox-waiting" title="Waiting for employees">
        {tradeGroup(waiting, 'No exchanges are waiting for an employee.', (t) => (
          <TradeCard key={t.id} trade={t}>
            <p className="text-sm text-fg-soft">
              Waiting for {t.counterpartyName} to accept or decline. Nothing for you to do yet.
            </p>
          </TradeCard>
        ))}
      </Group>
      {expired.length > 0 && (
        <Group id="inbox-expired" title="Expired, closing soon">
          <ul className="flex flex-col gap-3">
            {expired.map((t) => (
              <TradeCard key={t.id} trade={t}>
                <p className="text-sm text-fg-soft">
                  This request has expired and will be closed automatically. Nothing was swapped; no
                  action needed.
                </p>
              </TradeCard>
            ))}
          </ul>
        </Group>
      )}
      <Group id="inbox-uncovered" title="Starting soon, uncovered">
        <UncoveredList offers={offers.data} pending={offers.isPending} failed={offers.isError} />
      </Group>
    </div>
  );
}

function Group({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-lg font-semibold tracking-tight">
        {title}
      </h2>
      {children}
    </section>
  );
}

function TradeCard({ trade: t, children }: { trade: TradeReviewDto; children: ReactNode }) {
  const org = useOrg();
  const tz = org.timezone;
  const party =
    org.membershipId === t.initiatorMembershipId || org.membershipId === t.counterpartyMembershipId;
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-card border border-line bg-surface p-4 shadow-soft">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium break-words">Exchange between {partiesLabel(t)}</span>
        <TradeStatusBadge status={t.status} />
      </div>
      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted">
            {t.initiatorName} gives, {t.counterpartyName} takes
          </dt>
          <dd>{formatShiftTime(t.initiatorShift.startAt, t.initiatorShift.endAt, tz)}</dd>
          <dd className="text-muted">{t.initiatorShift.location ?? 'No location'}</dd>
        </div>
        <div>
          <dt className="text-muted">
            {t.counterpartyName} gives, {t.initiatorName} takes
          </dt>
          <dd>{formatShiftTime(t.counterpartyShift.startAt, t.counterpartyShift.endAt, tz)}</dd>
          <dd className="text-muted">{t.counterpartyShift.location ?? 'No location'}</dd>
        </div>
      </dl>
      <p className="text-sm text-fg-soft">
        {t.initiatorName} asked on {formatDateTime(t.initiatorConsentedAt, tz)}.{' '}
        {t.counterpartyConsentedAt
          ? `${t.counterpartyName} agreed on ${formatDateTime(t.counterpartyConsentedAt, tz)}. `
          : ''}
        Expires {formatDateTime(t.expiresAt, tz)}.
      </p>
      {party && (
        <p className="text-sm text-fg-soft">
          You are part of this exchange, so another manager may need to approve it.
        </p>
      )}
      {children}
    </li>
  );
}

function BlockedReasons({ trade: t }: { trade: TradeReviewDto }) {
  const sides = [
    { side: 'initiator', name: t.initiatorName, rules: t.recheck.initiator.failedRules },
    { side: 'counterparty', name: t.counterpartyName, rules: t.recheck.counterparty.failedRules },
  ].filter((s) => s.rules.length > 0);
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="font-medium text-danger">
        Can&apos;t be approved: after the exchange the schedule would break a rule.
      </p>
      {sides.length > 0 && (
        <ul className="flex flex-col gap-1">
          {sides.map((s) => (
            <li key={s.side}>
              {s.name}: {ruleLabels(s.rules)}
            </li>
          ))}
        </ul>
      )}
      <p className="text-fg-soft">
        Next step: reject it. Both people are told, and each keeps their own shift.
      </p>
    </div>
  );
}

function RejectButton({
  trade,
  busy,
  onAct,
}: {
  trade: TradeReviewDto;
  busy: boolean;
  onAct: Act;
}) {
  return (
    <Button
      className="min-h-11"
      variant="outline"
      disabled={busy}
      aria-label={`Reject exchange between ${partiesLabel(trade)}`}
      onClick={() => onAct(trade, 'reject')}
    >
      Reject
    </Button>
  );
}

function UncoveredList({
  offers,
  pending,
  failed,
}: {
  offers: OfferSummaryDto[] | undefined;
  pending: boolean;
  failed: boolean;
}) {
  const org = useOrg();
  if (pending) return <p>Loading…</p>;
  if (failed || !offers) return <p>Could not load offers. Please try again.</p>;
  const now = Date.now();
  const soon = offers.filter((o) => {
    const start = Date.parse(o.shift.startAt);
    return start > now && start <= now + UNCOVERED_WINDOW_MS;
  });
  if (soon.length === 0)
    return <EmptyState icon={CalendarClock} title="No uncovered shifts in the next 48 hours." />;
  return (
    <ul className="flex flex-col gap-3">
      {soon.map((o) => {
        const time = formatShiftTime(o.shift.startAt, o.shift.endAt, org.timezone);
        return (
          <li
            key={o.id}
            className="flex min-w-0 flex-col gap-2 rounded-card border border-line bg-surface p-4 shadow-soft"
          >
            <span className="font-medium">{time}</span>
            <span className="text-sm text-muted">{o.shift.location ?? 'No location'}</span>
            {o.originalOwnerName && (
              <span className="text-sm">Given away by {o.originalOwnerName}</span>
            )}
            <span className="text-sm">
              {o.pendingCount === 0
                ? 'No one has offered to take it yet.'
                : `${o.pendingCount} ${o.pendingCount === 1 ? 'person has' : 'people have'} offered to take it.`}
            </span>
            <Link
              to={`/orgs/${org.organizationId}/review/${o.id}`}
              aria-label={`Open offer for ${time}`}
              className="inline-flex min-h-11 items-center self-start font-medium text-accent underline underline-offset-2"
            >
              Open offer
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
