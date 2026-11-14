import type { TradeDto, TradeShiftDto } from '@shiftswap/shared';
import { useRef } from 'react';
import { Link, useParams } from 'react-router';
import { Feedback } from '../../components/Feedback';
import { PageHeader } from '../../components/ui/page-header';
import { formatShiftTime } from '../../lib/format';
import { useOrg } from '../org/useOrg';
import { useTrade, useTradeMutation } from './useTrades';
import { TradeActions } from './TradeActions';
import { TradeStatusBadge } from './TradeStatusBadge';
import {
  canTryAgain,
  isParty,
  needsViewerAnswer,
  otherParty,
  partiesLabel,
  statusSentence,
  tradeResponsibility,
  viewerSides,
} from './trade-copy';

function Side({
  id,
  title,
  shift,
  who,
  timezone,
}: {
  id: string;
  title: string;
  shift: TradeShiftDto;
  who: string;
  timezone: string;
}) {
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-1 rounded-card border border-line bg-surface p-4"
    >
      <h2 id={id} className="text-xs font-semibold tracking-wider text-muted uppercase">
        {title}
      </h2>
      <p className="font-semibold tabular-nums">
        {formatShiftTime(shift.startAt, shift.endAt, timezone)}
      </p>
      <p className="text-sm text-muted">{shift.location ?? 'No location'}</p>
      <p className="text-sm text-muted">{who}</p>
    </section>
  );
}

export function TradeDetailPage() {
  const org = useOrg();
  const { tradeId } = useParams();
  const trade = useTrade(tradeId);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const { error, notice, mutation, act } = useTradeMutation(() => feedbackRef.current?.focus());
  const back = (
    <Link
      to={`/orgs/${org.organizationId}/me/requests`}
      className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-2"
    >
      Back to my requests
    </Link>
  );
  const t = trade.data;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      {back}
      {trade.isPending && <p>Loading…</p>}
      {trade.isError && <p role="alert">Could not load this exchange. It may no longer exist.</p>}
      {t && (
        <>
          <PageHeader
            id="trade-heading"
            title={
              isParty(t, org.membershipId)
                ? `Exchange with ${otherParty(t, org.membershipId)}`
                : `Exchange between ${partiesLabel(t)}`
            }
            actions={
              <TradeStatusBadge
                status={t.status}
                needsYou={needsViewerAnswer(t, org.membershipId)}
              />
            }
          />
          <div className="flex flex-col gap-1">
            <p>{statusSentence(t, org.membershipId)}</p>
            <p className="font-medium empty:hidden">{tradeResponsibility(t, org.membershipId)}</p>
          </div>
          <Feedback error={error} notice={notice} containerRef={feedbackRef} collapse />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {sideProps(t, org.membershipId).map((side) => (
              <Side key={side.id} {...side} timezone={org.timezone} />
            ))}
          </div>
          <TradeActions trade={t} busy={mutation.isPending} onAct={act} />
          {canTryAgain(t, org.membershipId) && (
            <Link
              to={`/orgs/${org.organizationId}/me/shifts`}
              className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-2"
            >
              Choose another option in My shifts
            </Link>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The two cards. A party reads "You give / You get"; anyone else (a manager opening the link)
 * reads who gives which shift, by name.
 */
function sideProps(t: TradeDto, membershipId: string) {
  if (!isParty(t, membershipId)) {
    return [
      {
        id: 'side-initiator',
        title: `${t.initiatorName} gives`,
        shift: t.initiatorShift,
        who: `${t.counterpartyName} would take this shift`,
      },
      {
        id: 'side-counterparty',
        title: `${t.counterpartyName} gives`,
        shift: t.counterpartyShift,
        who: `${t.initiatorName} would take this shift`,
      },
    ];
  }
  const { give, get } = viewerSides(t, membershipId);
  const other = otherParty(t, membershipId);
  return [
    { id: 'side-give', title: 'You give', shift: give, who: `${other} would take this shift` },
    { id: 'side-get', title: 'You get', shift: get, who: `From ${other}` },
  ];
}
