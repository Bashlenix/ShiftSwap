import type { TradeShiftDto } from '@shiftswap/shared';
import { useRef } from 'react';
import { Link, useParams } from 'react-router';
import { Feedback } from '../../components/Feedback';
import { PageHeader } from '../../components/ui/page-header';
import { formatShiftTime } from '../../lib/format';
import { useOrg } from '../org/useOrg';
import { useTrade, useTradeMutation } from './useTrades';
import { TradeActions } from './TradeActions';
import { TradeStatusBadge } from './TradeStatusBadge';
import { otherParty, statusSentence, viewerSides } from './trade-copy';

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
      className="flex flex-col gap-1 rounded-card border border-slate-200 bg-surface p-4"
    >
      <h2 id={id} className="text-lg font-semibold">
        {title}
      </h2>
      <p>{formatShiftTime(shift.startAt, shift.endAt, timezone)}</p>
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
      to={`/orgs/${org.organizationId}/me/trades`}
      className="inline-flex min-h-11 items-center font-medium text-brand-strong underline underline-offset-2"
    >
      Back to my trades
    </Link>
  );
  const t = trade.data;
  const sides = t && viewerSides(t, org.membershipId);
  const other = t && otherParty(t, org.membershipId);

  return (
    <div className="flex flex-col gap-4">
      {back}
      {trade.isPending && <p>Loading…</p>}
      {trade.isError && <p role="alert">Could not load this exchange. It may no longer exist.</p>}
      {t && sides && (
        <>
          <PageHeader
            id="trade-heading"
            title={`Exchange with ${other}`}
            actions={<TradeStatusBadge status={t.status} />}
          />
          <p>{statusSentence(t, org.membershipId)}</p>
          <Feedback error={error} notice={notice} containerRef={feedbackRef} collapse />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Side
              id="side-give"
              title="You give"
              shift={sides.give}
              who={`${other} would take this shift`}
              timezone={org.timezone}
            />
            <Side
              id="side-get"
              title="You get"
              shift={sides.get}
              who={`From ${other}`}
              timezone={org.timezone}
            />
          </div>
          <TradeActions trade={t} busy={mutation.isPending} onAct={act} />
        </>
      )}
    </div>
  );
}
