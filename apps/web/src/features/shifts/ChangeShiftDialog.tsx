import type { ShiftDto } from '@shiftswap/shared';
import { ArrowLeftRight, ChevronRight, HandHelping, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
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
import { ExchangePicker } from '../trades/ExchangePicker';

type Step = 'choose' | 'exchange' | 'giveAway';

const TITLES: Record<Step, string> = {
  choose: 'Change this shift',
  exchange: 'Exchange this shift',
  giveAway: 'Give this shift away',
};

function Choice({
  icon: Icon,
  title,
  text,
  onClick,
}: {
  icon: LucideIcon;
  title: string;
  text: string;
  onClick: () => void;
}) {
  const id = useId();
  // The button holds only the title, so its visible text is its accessible name; the stretched
  // ::after makes the whole card the tap target.
  return (
    <div className="relative flex items-center gap-3 rounded-card border border-control bg-surface p-4 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand hover:bg-slate-100 motion-safe:transition-colors">
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-indigo-50 text-brand-strong">
        <Icon aria-hidden="true" className="size-5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <button
          type="button"
          aria-describedby={id}
          onClick={onClick}
          className="min-h-11 text-left font-medium outline-none after:absolute after:inset-0 after:rounded-card"
        >
          {title}
        </button>
        <span id={id} className="-mt-2 text-sm text-slate-700">
          {text}
        </span>
      </span>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
    </div>
  );
}

function Steps({
  shift,
  onExchangeProposed,
  onGiveAway,
}: {
  shift: ShiftDto;
  onExchangeProposed: (notice: string) => void;
  onGiveAway: (shift: ShiftDto) => void;
}) {
  const org = useOrg();
  const [step, setStep] = useState<Step>('choose');
  const titleRef = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  // A step swaps the dialog's content: put focus on the new title so it is read out. The first
  // render is left to the dialog's own focus handling.
  useEffect(() => {
    if (moved.current) titleRef.current?.focus();
  }, [step]);
  const go = (next: Step) => {
    moved.current = true;
    setStep(next);
  };
  const when = `${formatShiftTime(shift.startAt, shift.endAt, org.timezone)}${shift.location ? `, ${shift.location}` : ''}`;

  return (
    <>
      <DialogTitle ref={titleRef} tabIndex={-1} className="outline-none">
        {TITLES[step]}
      </DialogTitle>
      {step === 'choose' && (
        <>
          <DialogDescription>
            {when}. The shift stays yours until a change is approved.
          </DialogDescription>
          <div className="mt-4 flex flex-col gap-3">
            <Choice
              icon={ArrowLeftRight}
              title="Exchange this shift"
              text="Swap with a colleague's shift, so you keep working hours."
              onClick={() => go('exchange')}
            />
            <Choice
              icon={HandHelping}
              title="Give this shift away"
              text="A colleague takes it over. You may work fewer hours."
              onClick={() => go('giveAway')}
            />
          </div>
          <div className="mt-6 flex justify-end">
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
          </div>
        </>
      )}
      {step === 'exchange' && (
        <>
          <DialogDescription>
            {when}. Pick a colleague&apos;s shift to swap with. The colleague must accept and a
            manager must approve. Your shift does not change until then.
          </DialogDescription>
          <div className="mt-4">
            <ExchangePicker
              shift={shift}
              onProposed={onExchangeProposed}
              onBack={() => go('choose')}
            />
          </div>
        </>
      )}
      {step === 'giveAway' && (
        <>
          <DialogDescription>{when}.</DialogDescription>
          <ul className="mt-3 flex list-disc flex-col gap-1.5 pl-5 text-sm text-slate-700">
            <li>
              Colleagues who are allowed to take it can ask for it. A manager approves who gets it.
            </li>
            <li>The shift stays yours until then. It is not guaranteed that someone takes it.</li>
            <li>Once approved, you have fewer scheduled hours.</li>
          </ul>
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => go('choose')}>
              Back
            </Button>
            <Button onClick={() => onGiveAway(shift)}>Give shift away</Button>
          </div>
        </>
      )}
    </>
  );
}

/**
 * The one entry point for changing an assigned shift: choose between an exchange and a
 * give-away, then finish that flow in the same dialog. Nothing is sent before the last step,
 * and a failed exchange never turns into a give-away on its own.
 */
export function ChangeShiftDialog({
  shift,
  onClose,
  onExchangeProposed,
  onGiveAway,
  onCloseAutoFocus,
}: {
  shift: ShiftDto | null;
  onClose: () => void;
  onExchangeProposed: (notice: string) => void;
  onGiveAway: (shift: ShiftDto) => void;
  onCloseAutoFocus?: ComponentProps<typeof DialogContent>['onCloseAutoFocus'];
}) {
  return (
    <Dialog open={shift !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[85vh] max-w-lg overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {shift && (
          <Steps
            key={shift.id}
            shift={shift}
            onExchangeProposed={onExchangeProposed}
            onGiveAway={onGiveAway}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
