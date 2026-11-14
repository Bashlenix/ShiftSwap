import { useQuery } from '@tanstack/react-query';
import { HandHelping } from 'lucide-react';
import type { OfferSummaryDto } from '@shiftswap/shared';
import { useRef } from 'react';
import { Link, useParams } from 'react-router';
import { Feedback } from '../../components/Feedback';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { EmptyState } from '../../components/ui/empty-state';
import { PageHeader } from '../../components/ui/page-header';
import { apiFetch } from '../../lib/api';
import { DateTile, shiftHours, ShiftTimeHeading } from '../../components/ShiftWhen';
import { formatShiftTime } from '../../lib/format';
import { orgApi, useOrg } from '../org/useOrg';
import { APPROVED, WAITING_MANAGER } from '../requests/request-copy';
import { useOfferMutation } from '../org/useOfferMutation';
import { useSkillNames } from '../org/useSkillNames';

/**
 * "Find extra shifts": open shifts (taken at once) and colleagues' give-aways (a manager
 * decides). The server only lists shifts the caller may take; the buttons call the existing
 * claim / acceptance endpoints.
 */
export function OpenOffersPage() {
  const org = useOrg();
  // Set when a notification links to one offer: show only that one, with a way back to all.
  const { offerId } = useParams();
  const skillNames = useSkillNames();
  const { error, notice, mutation } = useOfferMutation();
  const feedbackRef = useRef<HTMLDivElement>(null);
  const offers = useQuery({
    queryKey: ['offers', org.organizationId, 'eligible'],
    queryFn: () => apiFetch<OfferSummaryDto[]>(orgApi(org, '/offers?scope=eligible')),
  });

  const shown = offerId ? offers.data?.filter((o) => o.id === offerId) : offers.data;
  const allLink = (
    <Link
      to={`/orgs/${org.organizationId}/offers`}
      className="font-medium text-accent underline underline-offset-2"
    >
      Show all extra shifts
    </Link>
  );

  // A taken shift leaves the list, and its button with it: keep focus on the result.
  const run = (method: 'POST' | 'DELETE', path: string, text: string) =>
    mutation.mutate(
      { method, path: orgApi(org, path), notice: text },
      { onSuccess: () => feedbackRef.current?.focus() },
    );

  return (
    <section
      aria-labelledby="open-offers-heading"
      className="mx-auto flex w-full max-w-2xl flex-col gap-4"
    >
      <PageHeader
        id="open-offers-heading"
        title="Find extra shifts"
        description="Shifts you are allowed to take, to work more hours."
      />
      <Feedback error={error} notice={notice} containerRef={feedbackRef} />
      {offers.isPending && <p>Loading…</p>}
      {offers.isError && <p role="alert">Could not load extra shifts. Please try again.</p>}
      {offerId && shown && shown.length > 0 && (
        <p className="text-sm text-muted">Showing the shift from your notification. {allLink}</p>
      )}
      {/* Right after taking it, the offer drops out of the list: don't call that "gone". */}
      {offerId && shown?.length === 0 && notice && <p className="text-sm">{allLink}</p>}
      {offerId && shown?.length === 0 && !notice && (
        <EmptyState icon={HandHelping} title="This shift is no longer available to you.">
          <p className="text-sm text-muted">
            Someone may have taken it, it may have expired, or you can no longer take it.
          </p>
          {allLink}
        </EmptyState>
      )}
      {!offerId && shown?.length === 0 && (
        <EmptyState icon={HandHelping} title="No extra shifts right now.">
          <p className="text-sm text-muted">
            New open shifts and shifts colleagues give away appear here, and you get a notification.
          </p>
        </EmptyState>
      )}
      {shown && shown.length > 0 && (
        <ul aria-label="Extra shifts you can take" className="flex flex-col gap-3">
          {shown.map((o) => {
            const when = formatShiftTime(o.shift.startAt, o.shift.endAt, org.timezone);
            const open = o.kind === 'OPEN_SHIFT';
            const mine = o.myAcceptanceStatus;
            // Same wording as the request cards in My requests.
            const requestBadge =
              mine === 'PENDING' ? WAITING_MANAGER : mine === 'SELECTED' ? APPROVED : null;
            return (
              <li
                key={o.id}
                className="flex flex-col gap-4 rounded-card border border-line bg-surface p-4 sm:p-5"
              >
                <div className="flex items-center gap-4">
                  <DateTile startAt={o.shift.startAt} timezone={org.timezone} />
                  <div className="flex min-w-0 flex-col gap-1">
                    <ShiftTimeHeading
                      startAt={o.shift.startAt}
                      endAt={o.shift.endAt}
                      timezone={org.timezone}
                      className="text-lg"
                    />
                    <p className="text-sm text-muted">
                      {skillNames(o.shift.requiredSkillIds)} ·{' '}
                      {shiftHours(o.shift.startAt, o.shift.endAt)}
                      {o.shift.location ? ` · ${o.shift.location}` : ''}
                    </p>
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  <p className="text-sm text-fg-soft">
                    {open
                      ? 'Open shift. It is yours as soon as you take it.'
                      : `${o.originalOwnerName ?? 'A colleague'} is giving this shift away. A manager decides who gets it.`}
                  </p>
                  {mine === 'INVALIDATED' && (
                    <p className="text-sm text-warning">
                      The shift changed, so your earlier request was closed. Ask again if you still
                      want it.
                    </p>
                  )}
                </div>
                <div className="flex flex-col items-start gap-3 [&>button]:w-full">
                  {requestBadge && (
                    <Badge tone={requestBadge.tone}>
                      <span aria-hidden="true">{requestBadge.symbol}</span>
                      {requestBadge.label}
                    </Badge>
                  )}
                  {open ? (
                    <Button
                      disabled={mutation.isPending}
                      aria-label={`Take this shift: ${when}`}
                      onClick={() =>
                        run(
                          'POST',
                          `/offers/${o.id}/claim`,
                          'Shift taken. It is now on your schedule.',
                        )
                      }
                    >
                      Take this shift
                    </Button>
                  ) : mine === 'PENDING' ? (
                    <Button
                      variant="outline"
                      disabled={mutation.isPending}
                      aria-label={`Withdraw request: ${when}`}
                      onClick={() =>
                        run('DELETE', `/offers/${o.id}/acceptances/me`, 'Request withdrawn.')
                      }
                    >
                      Withdraw request
                    </Button>
                  ) : mine === 'SELECTED' ? null : (
                    <Button
                      disabled={mutation.isPending}
                      aria-label={`Ask for this shift: ${when}`}
                      onClick={() =>
                        run(
                          'POST',
                          `/offers/${o.id}/acceptances`,
                          'Request sent. A manager decides who gets the shift; it is not yours yet.',
                        )
                      }
                    >
                      Ask for this shift
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-sm text-muted">
        You only see shifts you are allowed to take. The rules (rest time, daily and weekly hours,
        skills, availability) are company policy, not legal compliance.
      </p>
    </section>
  );
}
