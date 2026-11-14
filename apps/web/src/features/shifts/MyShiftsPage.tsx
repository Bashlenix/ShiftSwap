import { useQuery } from '@tanstack/react-query';
import { CalendarCheck, CalendarPlus } from 'lucide-react';
import type { OfferSummaryDto, ShiftDto } from '@shiftswap/shared';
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
import { useSkillNames } from '../org/useSkillNames';
import { needsViewerAnswer } from '../trades/trade-copy';
import { activeTradeByShift, useMyTrades } from '../trades/useTrades';
import { ChangeShiftDialog } from './ChangeShiftDialog';

const DAY_MS = 24 * 60 * 60 * 1000;
const TAP_LINK =
  'inline-flex min-h-11 items-center font-medium text-brand-strong underline underline-offset-2';

/** A pending request on a shift: what it is, plus the reminder that the shift is still theirs. */
function Pending({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <Badge tone="brand">
        <span aria-hidden="true">…</span>
        {label}
      </Badge>
      <p className="text-sm text-slate-700">{children}</p>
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
  const myOffers = useQuery({
    queryKey: ['offers', org.organizationId, 'mine'],
    queryFn: () => apiFetch<OfferSummaryDto[]>(orgApi(org, '/offers?scope=mine')),
  });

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
    <section aria-labelledby="my-shifts-heading" className="flex flex-col gap-4">
      <PageHeader
        id="my-shifts-heading"
        title="My shifts"
        description="Your shifts for the next 14 days."
        actions={
          // On wide screens the sidebar already shows this link.
          <Button asChild variant="outline" className="lg:hidden">
            <Link to={`${base}/offers`}>
              <CalendarPlus aria-hidden="true" />
              Find extra shifts
            </Link>
          </Button>
        }
      />
      {/* An exchange notice is newer than any give-away error still held by the offer hook. */}
      <Feedback
        error={tradeNotice ? null : error}
        notice={tradeNotice ?? notice}
        containerRef={feedbackRef}
        collapse
      />
      {toAnswer > 0 && (
        <p className="rounded-card border border-indigo-200 bg-indigo-50 px-4 py-2 text-sm">
          {toAnswer === 1
            ? 'A colleague asked to exchange shifts with you. '
            : `${toAnswer} colleagues asked to exchange shifts with you. `}
          <Link to={`${base}/me/requests`} className={TAP_LINK}>
            Answer in My requests
          </Link>
        </p>
      )}
      {shifts.isPending && <p>Loading…</p>}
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
          {shifts.data.map((s) => {
            const when = formatShiftTime(s.startAt, s.endAt, org.timezone);
            const own = openGiveAway(s.id);
            const tradeId = heldByTrade?.get(s.id);
            const beforeLeadTime =
              Date.now() < Date.parse(s.startAt) - org.offerLeadTimeMin * 60_000;
            const requestPending = s.openOfferId !== null || own !== undefined || !!tradeId;
            // One request per shift: while it is offered or in an exchange, no second request
            // can be started. While the trades are unknown (loading or failed) none is offered.
            const canChange = !requestPending && heldByTrade !== null && beforeLeadTime;
            return (
              <li
                key={s.id}
                className="flex flex-col gap-3 rounded-card border border-slate-200 bg-surface p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <h2 className="font-medium">{when}</h2>
                  <p className="text-sm text-muted">
                    {s.location ?? 'No location'} · {skillNames(s.requiredSkillIds)}
                  </p>
                  {tradeId && (
                    <Pending label="In an exchange request">
                      Still your shift until a manager approves the exchange. To choose something
                      else, withdraw the request first.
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
                </div>
                <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
                  {canChange && (
                    <Button
                      disabled={mutation.isPending}
                      aria-label={`Change this shift: ${when}`}
                      onClick={() => setChanging(s)}
                    >
                      Change this shift
                    </Button>
                  )}
                  {tradeId && (
                    <Link to={`${base}/me/trades/${tradeId}`} className={TAP_LINK}>
                      View exchange request
                    </Link>
                  )}
                  {own && (
                    <Button
                      variant="outline"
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
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-sm text-muted">
        Looking for a request you made?{' '}
        <Link to={`${base}/me/requests`} className={TAP_LINK}>
          See My requests
        </Link>
      </p>

      <ChangeShiftDialog
        shift={changing}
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
