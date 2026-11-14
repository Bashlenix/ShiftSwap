import { tradeReasonLabels, type ShiftDto, type TradeOptionDto } from '@shiftswap/shared';
import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ChevronRight } from 'lucide-react';
import { Feedback } from '../../components/Feedback';
import { Button } from '../../components/ui/button';
import { formatShiftTime } from '../../lib/format';
import { useOrg } from '../org/useOrg';
import { PROPOSE_PATH, useTradeMutation, useTradeOptions } from './useTrades';

type ExchangeShift = Pick<ShiftDto, 'id' | 'startAt' | 'endAt' | 'location'>;

/**
 * Two steps inside the "Change this shift" dialog: pick a compatible colleague shift, then
 * review exactly which shifts would change and send the request. Sending changes no shift.
 * The options come from the server (already filtered by the scheduling rules); this only shows
 * them. `onBack` returns to the exchange / give-away choice.
 */
export function ExchangePicker({
  shift,
  onProposed,
  onBack,
}: {
  shift: ExchangeShift;
  onProposed: (notice: string) => void;
  onBack: () => void;
}) {
  const org = useOrg();
  const options = useTradeOptions(shift.id);
  const { error, mutation } = useTradeMutation();
  const [picked, setPicked] = useState<TradeOptionDto | null>(null);
  // Choosing or going back replaces the content and removes the pressed button: move focus to
  // the new step so keyboard and screen-reader users land on it. Not on first render.
  const stepRef = useRef<HTMLDivElement>(null);
  const stepped = useRef(false);
  useEffect(() => {
    if (stepped.current) stepRef.current?.focus();
  }, [picked]);
  const pick = (o: TradeOptionDto | null) => {
    stepped.current = true;
    setPicked(o);
  };
  const time = (s: Pick<ShiftDto, 'startAt' | 'endAt'>) =>
    formatShiftTime(s.startAt, s.endAt, org.timezone);

  if (picked) {
    return (
      <div
        ref={stepRef}
        tabIndex={-1}
        role="group"
        aria-label="Review the exchange"
        className="flex flex-col gap-4 outline-none"
      >
        <dl className="flex flex-col text-sm">
          <div className="rounded-card border border-line bg-well p-4">
            <dt className="text-xs font-semibold tracking-wider text-muted uppercase">You give</dt>
            <dd className="mt-1 text-base font-semibold tabular-nums">{time(shift)}</dd>
            <dd className="text-muted">{shift.location ?? 'No location'}</dd>
          </div>
          <span
            aria-hidden="true"
            className="z-10 -my-2.5 grid size-8 place-items-center self-center rounded-full border border-line bg-surface text-muted"
          >
            <ArrowDown className="size-4" />
          </span>
          <div className="rounded-card border border-accent-line bg-accent-soft p-4">
            <dt className="text-xs font-semibold tracking-wider text-accent uppercase">
              You get from {picked.ownerName}
            </dt>
            <dd className="mt-1 text-base font-semibold tabular-nums">{time(picked.shift)}</dd>
            <dd className="text-muted">{picked.shift.location ?? 'No location'}</dd>
          </div>
        </dl>
        <p className="text-sm text-fg-soft">
          {picked.ownerName} has to accept, then a manager has to approve. Until then you still work
          your own shift.
        </p>
        <div className="flex flex-col gap-2">
          <Button
            size="lg"
            disabled={mutation.isPending}
            onClick={() =>
              mutation.mutate(
                {
                  path: PROPOSE_PATH,
                  body: { myShiftId: shift.id, theirShiftId: picked.shift.id },
                  notice: '',
                },
                {
                  onSuccess: () =>
                    onProposed(
                      `Exchange request sent to ${picked.ownerName}. They have to accept and a manager has to approve. Your shift does not change until then.`,
                    ),
                  // The options are refetched; show the error next to the fresh list.
                  onError: () => pick(null),
                },
              )
            }
          >
            Send exchange request
          </Button>
          <Button variant="ghost" disabled={mutation.isPending} onClick={() => pick(null)}>
            Back to options
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={stepRef}
      tabIndex={-1}
      role="group"
      aria-label="Exchange options"
      className="flex flex-col gap-3 outline-none"
    >
      <Feedback error={error} collapse />
      {options.isPending && <p className="text-muted">Loading…</p>}
      {options.isError && <p role="alert">Could not load exchange options. Please try again.</p>}
      {options.data?.length === 0 && (
        <div className="rounded-card border border-dashed border-line p-5 text-center">
          <p className="font-medium">No compatible exchanges right now</p>
          <p className="mt-1 text-sm text-muted">
            No colleague&apos;s shift fits the scheduling rules for both of you. Try again later, or
            go back to see your other option.
          </p>
        </div>
      )}
      {options.data && options.data.length > 0 && (
        <ul className="flex flex-col gap-3">
          {options.data.map((o) => {
            const id = `option-${o.shift.id}`;
            return (
              <li
                key={o.shift.id}
                className="relative flex items-center gap-3 rounded-card border border-line bg-well p-4 motion-safe:transition-colors hover:border-control hover:bg-raised has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent"
              >
                <span
                  aria-hidden="true"
                  className="grid size-10 shrink-0 place-items-center rounded-full border border-line bg-surface text-sm font-semibold"
                >
                  {initials(o.ownerName)}
                </span>
                <div id={id} className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-semibold tabular-nums">{time(o.shift)}</span>
                  <span className="text-sm text-muted">
                    {o.ownerName} · {o.shift.location ?? 'No location'}
                  </span>
                  <ul className="mt-1.5 flex flex-wrap gap-1.5 text-xs text-fg-soft">
                    {tradeReasonLabels(o.reasons).map((r) => (
                      <li
                        key={r}
                        className="rounded-full border border-line px-2 py-1 leading-none"
                      >
                        {r}
                      </li>
                    ))}
                  </ul>
                </div>
                {/* The whole card is the tap target; the chevron is the visible control. */}
                <button
                  type="button"
                  aria-label={`Choose exchange with ${o.ownerName}, ${time(o.shift)}`}
                  aria-describedby={id}
                  onClick={() => pick(o)}
                  className="-mr-1 grid size-11 shrink-0 place-items-center rounded-full border border-line outline-none after:absolute after:inset-0 after:rounded-card"
                >
                  <ChevronRight aria-hidden="true" className="size-4" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <Button variant="ghost" className="self-center" onClick={onBack}>
        Back
      </Button>
    </div>
  );
}

/** `Anna Schmidt` → `AS`. */
function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}
