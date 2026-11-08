import { tradeReasonLabels, type ShiftDto } from '@shiftswap/shared';
import type { ComponentProps } from 'react';
import { Feedback } from '../../components/Feedback';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog';
import { formatShiftTime } from '../../lib/format';
import { useOrg } from '../org/useOrg';
import { PROPOSE_PATH, useTradeMutation, useTradeOptions } from './useTrades';

type ExchangeShift = Pick<ShiftDto, 'id' | 'startAt' | 'endAt' | 'location'>;

function Options({
  shift,
  onProposed,
}: {
  shift: ExchangeShift;
  onProposed: (notice: string) => void;
}) {
  const org = useOrg();
  const options = useTradeOptions(shift.id);
  const { error, mutation } = useTradeMutation();
  return (
    <>
      <Feedback error={error} collapse />
      {options.isPending && <p>Loading…</p>}
      {options.isError && <p role="alert">Could not load exchange options. Please try again.</p>}
      {options.data?.length === 0 && (
        <p className="rounded-card border border-dashed border-slate-300 p-4 text-center font-medium">
          No compatible exchanges right now
        </p>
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
                  <span className="text-sm">
                    {formatShiftTime(o.shift.startAt, o.shift.endAt, org.timezone)}
                  </span>
                  <span className="text-sm text-muted">{o.shift.location ?? 'No location'}</span>
                  <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm text-slate-700">
                    {tradeReasonLabels(o.reasons).map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </div>
                <Button
                  className="min-h-11 self-start"
                  disabled={mutation.isPending}
                  aria-label={`Propose exchange with ${o.ownerName}, ${formatShiftTime(o.shift.startAt, o.shift.endAt, org.timezone)}`}
                  aria-describedby={id}
                  onClick={() =>
                    mutation.mutate(
                      {
                        path: PROPOSE_PATH,
                        body: { myShiftId: shift.id, theirShiftId: o.shift.id },
                        notice: '',
                      },
                      {
                        onSuccess: () =>
                          onProposed(
                            `Exchange proposed to ${o.ownerName}. They have to accept and a manager has to approve. Your shift does not change until then.`,
                          ),
                      },
                    )
                  }
                >
                  Propose exchange
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** Pick a compatible colleague shift to exchange `shift` with. Proposing changes no shift. */
export function ExchangeDialog({
  shift,
  onClose,
  onProposed,
  onCloseAutoFocus,
}: {
  shift: ExchangeShift | null;
  onClose: () => void;
  onProposed: (notice: string) => void;
  onCloseAutoFocus?: ComponentProps<typeof DialogContent>['onCloseAutoFocus'];
}) {
  const org = useOrg();
  return (
    <Dialog open={shift !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[85vh] max-w-lg overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogTitle>Exchange this shift</DialogTitle>
        <DialogDescription>
          {shift &&
            `${formatShiftTime(shift.startAt, shift.endAt, org.timezone)}${shift.location ? `, ${shift.location}` : ''}. `}
          Pick a colleague&apos;s shift to swap with. The colleague must accept and a manager must
          approve. Your shift does not change until then.
        </DialogDescription>
        <div className="mt-4 flex flex-col gap-3">
          {shift && <Options shift={shift} onProposed={onProposed} />}
        </div>
        <div className="mt-6 flex justify-end">
          <DialogClose asChild>
            <Button variant="outline" className="min-h-11">
              Close
            </Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
