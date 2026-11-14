import { tradeReasonLabels, type ShiftDto, type TradeOptionDto } from '@shiftswap/shared';
import { useEffect, useRef, useState } from 'react';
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
        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <div className="rounded-card border border-slate-200 p-3">
            <dt className="font-medium">You give</dt>
            <dd>{time(shift)}</dd>
            <dd className="text-muted">{shift.location ?? 'No location'}</dd>
          </div>
          <div className="rounded-card border border-slate-200 p-3">
            <dt className="font-medium">You get from {picked.ownerName}</dt>
            <dd>{time(picked.shift)}</dd>
            <dd className="text-muted">{picked.shift.location ?? 'No location'}</dd>
          </div>
        </dl>
        <p className="text-sm text-slate-700">
          {picked.ownerName} has to accept, then a manager has to approve. Until then you still work
          your own shift.
        </p>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" disabled={mutation.isPending} onClick={() => pick(null)}>
            Back to options
          </Button>
          <Button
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
      {options.isPending && <p>Loading…</p>}
      {options.isError && <p role="alert">Could not load exchange options. Please try again.</p>}
      {options.data?.length === 0 && (
        <div className="rounded-card border border-dashed border-slate-300 p-4 text-center">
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
                className="flex flex-col gap-2 rounded-card border border-slate-200 p-3"
              >
                <div id={id} className="flex flex-col gap-0.5">
                  <span className="font-medium">{o.ownerName}</span>
                  <span className="text-sm">{time(o.shift)}</span>
                  <span className="text-sm text-muted">{o.shift.location ?? 'No location'}</span>
                  <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm text-slate-700">
                    {tradeReasonLabels(o.reasons).map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </div>
                <Button
                  variant="outline"
                  className="self-start"
                  aria-label={`Choose exchange with ${o.ownerName}, ${time(o.shift)}`}
                  aria-describedby={id}
                  onClick={() => pick(o)}
                >
                  Choose exchange
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-3 flex justify-end">
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}
