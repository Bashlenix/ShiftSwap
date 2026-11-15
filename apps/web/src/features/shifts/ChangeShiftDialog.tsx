import type { ShiftDto } from '@shiftswap/shared';
import { ArrowLeftRight, Send, ShieldCheck, X } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { DateTile, shiftHours, ShiftTimeHeading } from '../../components/ShiftWhen';
import { ActionTile } from '../../components/ui/action-tile';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog';
import { useOrg } from '../org/useOrg';
import { useSkillNames } from '../org/useSkillNames';
import { ExchangePicker } from '../trades/ExchangePicker';

type Step = 'choose' | 'exchange' | 'giveAway';

const TITLES: Record<Step, string> = {
  choose: 'Change this shift',
  exchange: 'Exchange this shift',
  giveAway: 'Give this shift away',
};

/** What a give-away means, in the order an employee asks: who, until when, what it costs. */
const GIVE_AWAY_FACTS = [
  'Colleagues who are allowed to take it can ask for it. A manager approves who gets it.',
  'The shift stays yours until then. It is not guaranteed that someone takes it.',
  'Once approved, you have fewer scheduled hours.',
];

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
  const skillNames = useSkillNames();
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

  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <DialogTitle ref={titleRef} tabIndex={-1} className="pt-1.5 text-xl outline-none">
          {TITLES[step]}
        </DialogTitle>
        <DialogClose asChild>
          <Button variant="ghost" className="-mt-1 -mr-2 size-11 shrink-0 px-0" aria-label="Close">
            <X aria-hidden="true" className="size-5" />
          </Button>
        </DialogClose>
      </div>
      {/* The shift every step is about: always in view, so nobody changes the wrong one. */}
      <div className="mt-4 flex items-center gap-4 rounded-card border border-line bg-well p-3">
        <DateTile startAt={shift.startAt} timezone={org.timezone} className="bg-surface" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <ShiftTimeHeading
            as="h3"
            startAt={shift.startAt}
            endAt={shift.endAt}
            timezone={org.timezone}
            className="text-lg"
          />
          <p className="text-sm text-muted">
            {skillNames(shift.requiredSkillIds)} · {shiftHours(shift.startAt, shift.endAt)}
            {shift.location ? ` · ${shift.location}` : ''}
          </p>
        </div>
      </div>
      {step === 'choose' && (
        <>
          <DialogDescription className="sr-only">
            Choose between an exchange and a give-away.
          </DialogDescription>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <ActionTile
              stacked
              icon={ArrowLeftRight}
              title="Exchange"
              text="Get another shift instead, so you keep working hours."
              onClick={() => go('exchange')}
            />
            <ActionTile
              stacked
              icon={Send}
              title="Give away"
              text="Ask someone to take your shift. You may work fewer hours."
              onClick={() => go('giveAway')}
            />
          </div>
          <p className="mt-4 flex items-center gap-2 text-sm text-muted">
            <ShieldCheck aria-hidden="true" className="size-4 shrink-0" />
            The shift stays yours until a change is approved.
          </p>
        </>
      )}
      {step === 'exchange' && (
        <>
          <DialogDescription>
            Pick a colleague&apos;s shift to swap with. The colleague must accept and a manager must
            approve. Your shift does not change until then.
          </DialogDescription>
          <div className="mt-4">
            <ExchangePicker
              shift={shift}
              onProposed={onExchangeProposed}
              onBack={() => go('choose')}
              onGiveAwayInstead={() => go('giveAway')}
            />
          </div>
        </>
      )}
      {step === 'giveAway' && (
        <>
          <DialogDescription className="sr-only">
            What giving this shift away means for you.
          </DialogDescription>
          <ul className="mt-4 flex flex-col gap-3 text-sm text-fg-soft">
            {GIVE_AWAY_FACTS.map((fact, i) => (
              <li key={fact} className="flex gap-3">
                <span
                  aria-hidden="true"
                  className="grid size-6 shrink-0 place-items-center rounded-full bg-raised text-xs font-semibold text-fg"
                >
                  {i + 1}
                </span>
                <span>{fact}</span>
              </li>
            ))}
          </ul>
          <div className="mt-6 flex flex-col gap-2">
            <Button size="lg" onClick={() => onGiveAway(shift)}>
              Give shift away
            </Button>
            <Button variant="ghost" onClick={() => go('choose')}>
              Back
            </Button>
          </div>
        </>
      )}
    </>
  );
}

/**
 * The one entry point for changing an assigned shift: choose between an exchange and a
 * give-away, then finish that flow in the same sheet. Nothing is sent before the last step,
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
      <DialogContent className="sm:max-w-lg" onCloseAutoFocus={onCloseAutoFocus}>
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
