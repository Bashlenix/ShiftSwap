import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarCheck, Inbox, PlusCircle } from 'lucide-react';
import type { OfferSummaryDto, ShiftDto, TradeDto } from '@shiftswap/shared';
import { useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Feedback } from '../../components/Feedback';
import { DateTile, shiftHours, ShiftTimeHeading } from '../../components/ShiftWhen';
import { ActionTile } from '../../components/ui/action-tile';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { EmptyState } from '../../components/ui/empty-state';
import { PageHeader } from '../../components/ui/page-header';
import { apiFetch } from '../../lib/api';
import { formatShiftTime } from '../../lib/format';
import { cn } from '../../lib/utils';
import { orgApi, useOrg } from '../org/useOrg';
import { useOfferMutation } from '../org/useOfferMutation';
import { useSkillNames } from '../org/useSkillNames';
import { giveAwayView, takeView } from '../requests/request-copy';
import { isCounterparty, needsViewerAnswer } from '../trades/trade-copy';
import { ACTIVE_TRADE_STATUSES, activeTradeByShift, useMyTrades } from '../trades/useTrades';
import { ChangeShiftDialog } from './ChangeShiftDialog';

const DAY_MS = 24 * 60 * 60 * 1000;
const TAP_LINK =
  'inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-2';

/**
 * How the viewer can free a shift held by an active exchange, named after their own button in
 * TradeActions: the initiator withdraws; the counterparty declines (PROPOSED) or withdraws their
 * agreement (PENDING_MANAGER_APPROVAL).
 */
function exchangeHoldText(trade: TradeDto | undefined, membershipId: string): string {
  const step =
    trade && isCounterparty(trade, membershipId)
      ? trade.status === 'PROPOSED'
        ? 'decline the request'
        : 'withdraw your agreement'
      : 'withdraw the request';
  return `Still your shift until a manager approves the exchange. To choose something else, ${step} first.`;
}

/** A pending request on a shift: what it is, plus the reminder that the shift is still theirs. */
function Pending({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1.5">
      <Badge tone="brand">
        <span aria-hidden="true">…</span>
        {label}
      </Badge>
      <p className="text-sm text-muted">{children}</p>
    </div>
  );
}

export function MyShiftsPage() {
  const org = useOrg();
  const base = `/orgs/${org.organizationId}`;
  const skillNames = useSkillNames();
  const { error, notice, mutation } = useOfferMutation();
  const feedbackRef = useRef<HTMLDivElement>(null);
  const focusFeedback = useRef(false);
  // The shift as it was when the dialog opened; the dialog reads the live row below.
  const [changing, setChanging] = useState<ShiftDto | null>(null);
  const [tradeNotice, setTradeNotice] = useState<string | null>(null);
  const trades = useMyTrades();
  // Until trades are known, no change is offered: the shift may already be held by an exchange.
  const heldByTrade = trades.data ? activeTradeByShift(trades.data) : null;
  const toAnswer = trades.data?.filter((t) => needsViewerAnswer(t, org.membershipId)).length ?? 0;
  // Fixed per mount so the query key stays stable across renders.
  const [range] = useState(() => {
    const now = Date.now();
    return { from: new Date(now).toISOString(), to: new Date(now + 14 * DAY_MS).toISOString() };
  });

  const shifts = useQuery({
    queryKey: ['shifts', org.organizationId, 'mine', range.from],
    queryFn: () =>
      apiFetch<ShiftDto[]>(orgApi(org, `/shifts?mine=true&from=${range.from}&to=${range.to}`)),
  });
  // The refetched row, so changes saved inside the dialog (the exchange opt-in) show when a step
  // is reopened; the snapshot only if the row has left the list meanwhile.
  const changingShift = changing
    ? (shifts.data?.find((s) => s.id === changing.id) ?? changing)
    : null;
  const myOffers = useQuery({
    queryKey: ['offers', org.organizationId, 'mine'],
    queryFn: () => apiFetch<OfferSummaryDto[]>(orgApi(org, '/offers?scope=mine')),
  });

  // The same split as the "In progress" section of My requests, so both screens agree.
  const inProgress =
    (trades.data?.filter(
      (t) => ACTIVE_TRADE_STATUSES.has(t.status) && !needsViewerAnswer(t, org.membershipId),
    ).length ?? 0) +
    (myOffers.data?.filter((o) =>
      o.originalOwnerMembershipId === org.membershipId
        ? giveAwayView(o, org.membershipId).active
        : takeView(o, org.membershipId).active,
    ).length ?? 0);

  const openGiveAway = (shiftId: string) =>
    myOffers.data?.find(
      (o) => o.shift.id === shiftId && o.status === 'OPEN' && o.kind === 'GIVE_AWAY',
    );

  function giveAway(shift: ShiftDto) {
    focusFeedback.current = true;
    setChanging(null);
    setTradeNotice(null);
    mutation.mutate({
      method: 'POST',
      path: orgApi(org, '/offers'),
      body: { shiftId: shift.id, kind: 'GIVE_AWAY' },
      notice: 'Shift offered to your colleagues. It stays yours until a manager approves someone.',
    });
  }

  return (
    <section
      aria-labelledby="my-shifts-heading"
      className="mx-auto flex w-full max-w-2xl flex-col gap-4"
    >
      <PageHeader id="my-shifts-heading" title="My shifts" description="Your next 14 days." />
      {/* An exchange notice is newer than any give-away error still held by the offer hook. */}
      <Feedback
        error={tradeNotice ? null : error}
        notice={tradeNotice ?? notice}
        containerRef={feedbackRef}
        collapse
      />
      {toAnswer > 0 && (
        <p className="flex flex-wrap items-center justify-between gap-x-3 rounded-card border border-accent-line bg-accent-soft px-4 py-1.5 text-sm">
          <span>
            {toAnswer === 1
              ? 'A colleague asked to exchange shifts with you.'
              : `${toAnswer} colleagues asked to exchange shifts with you.`}
          </span>
          <Link to={`${base}/me/requests`} className={TAP_LINK}>
            Answer in My requests
            <ArrowRight aria-hidden="true" className="ml-1 size-4" />
          </Link>
        </p>
      )}
      {shifts.isPending && <p className="text-muted">Loading…</p>}
      {shifts.isError && <p role="alert">Could not load your shifts. Please try again.</p>}
      {myOffers.isError && (
        <p role="alert">Could not load your offers. Please reload the page to withdraw one.</p>
      )}
      {trades.isError && (
        <p role="alert">
          Could not check your open requests, so shifts cannot be changed right now. Please reload
          the page.
        </p>
      )}
      {shifts.data?.length === 0 && (
        <EmptyState icon={CalendarCheck} title="You have no shifts in the next 14 days." />
      )}
      {shifts.data && shifts.data.length > 0 && (
        <ul aria-label="Your shifts in the next 14 days" className="flex flex-col gap-3">
          {shifts.data.map((s, index) => {
            const when = formatShiftTime(s.startAt, s.endAt, org.timezone);
            const own = openGiveAway(s.id);
            const tradeId = heldByTrade?.get(s.id);
            const beforeLeadTime =
              Date.now() < Date.parse(s.startAt) - org.offerLeadTimeMin * 60_000;
            const requestPending = s.openOfferId !== null || own !== undefined || !!tradeId;
            // One request per shift: while it is offered or in an exchange, no second request
            // can be started. While the trades are unknown (loading or failed) none is offered.
            const canChange = !requestPending && heldByTrade !== null && beforeLeadTime;
            // The next shift is the hero: larger, and the only filled button on the screen.
            const next = index === 0;
            return (
              <li
                key={s.id}
                className={cn(
                  'flex flex-col gap-4 rounded-card border border-line bg-surface',
                  next ? 'p-5' : 'p-4',
                )}
              >
                <div className="flex items-center gap-4">
                  <DateTile startAt={s.startAt} timezone={org.timezone} />
                  <div className="flex min-w-0 flex-col gap-1">
                    {next && (
                      <p className="text-xs font-semibold tracking-wider text-accent uppercase">
                        Next shift
                      </p>
                    )}
                    <ShiftTimeHeading
                      startAt={s.startAt}
                      endAt={s.endAt}
                      timezone={org.timezone}
                      className={next ? 'text-2xl' : 'text-lg'}
                    />
                    <p className="text-sm text-muted">
                      {skillNames(s.requiredSkillIds)} · {shiftHours(s.startAt, s.endAt)}
                      {s.location ? ` · ${s.location}` : ''}
                    </p>
                  </div>
                </div>
                {tradeId && (
                  <Pending label="In an exchange request">
                    {exchangeHoldText(
                      trades.data?.find((t) => t.id === tradeId),
                      org.membershipId,
                    )}
                  </Pending>
                )}
                {!tradeId && requestPending && (
                  <Pending label="Offered to colleagues">
                    {own && own.pendingCount > 0
                      ? `${own.pendingCount === 1 ? '1 colleague wants' : `${own.pendingCount} colleagues want`} it. Still your shift until a manager approves.`
                      : 'Still your shift until someone takes it and a manager approves.'}{' '}
                    To choose something else, withdraw the offer first.
                  </Pending>
                )}
                {!requestPending && !beforeLeadTime && (
                  <p className="text-sm text-muted">Starts too soon to be changed.</p>
                )}
                {canChange && (
                  <Button
                    variant={next ? 'default' : 'outline'}
                    size={next ? 'lg' : 'default'}
                    className="w-full"
                    disabled={mutation.isPending}
                    aria-label={`Change this shift: ${when}`}
                    onClick={() => setChanging(s)}
                  >
                    Change this shift
                  </Button>
                )}
                {tradeId && (
                  <Button asChild variant="outline" className="w-full">
                    <Link to={`${base}/me/trades/${tradeId}`}>View exchange request</Link>
                  </Button>
                )}
                {own && (
                  <Button
                    variant="outline"
                    className="w-full"
                    disabled={mutation.isPending}
                    aria-label={`Withdraw offer: ${when}`}
                    onClick={() => {
                      setTradeNotice(null);
                      mutation.mutate({
                        method: 'POST',
                        path: orgApi(org, `/offers/${own.id}/cancel`),
                        body: { version: own.version },
                        notice: 'Offer withdrawn. The shift stays yours.',
                      });
                    }}
                  >
                    Withdraw offer
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <ActionTile
          icon={PlusCircle}
          title="Find extra shifts"
          text="Browse shifts you can pick up to work more hours."
          to={`${base}/offers`}
        />
        <ActionTile
          icon={Inbox}
          title="My requests"
          text={
            inProgress > 0
              ? `${inProgress} in progress. See who has to act next.`
              : 'Follow your exchanges and give-aways.'
          }
          to={`${base}/me/requests`}
        />
      </div>

      <ChangeShiftDialog
        shift={changingShift}
        onClose={() => setChanging(null)}
        onGiveAway={giveAway}
        onExchangeProposed={(text) => {
          focusFeedback.current = true;
          setTradeNotice(text);
          setChanging(null);
        }}
        onCloseAutoFocus={(e) => {
          // After a request is sent the trigger is gone; announce the result instead.
          if (focusFeedback.current) {
            e.preventDefault();
            feedbackRef.current?.focus();
            focusFeedback.current = false;
          }
        }}
      />
    </section>
  );
}
