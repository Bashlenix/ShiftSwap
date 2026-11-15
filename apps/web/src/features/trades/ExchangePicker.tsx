import {
  MATCH_TYPE_LABELS,
  tradeReasonLabels,
  type ShiftDto,
  type TradeOptionDto,
} from '@shiftswap/shared';
import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ChevronRight } from 'lucide-react';
import { Feedback } from '../../components/Feedback';
import { hoursBetween, shiftHours } from '../../components/ShiftWhen';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { formatShiftTime } from '../../lib/format';
import { errorMessage } from '../../lib/error-messages';
import { useOrg } from '../org/useOrg';
import { PROPOSE_PATH, useExchangeInterest, useTradeMutation, useTradeOptions } from './useTrades';

type ExchangeShift = Pick<ShiftDto, 'id' | 'startAt' | 'endAt' | 'location' | 'openToExchange'>;

/** How many suggestions show before "See n more". */
const INITIAL_VISIBLE = 3;

/** `4 h scheduled`: scheduled time only, never pay. */
function scheduledHours(s: Pick<ShiftDto, 'startAt' | 'endAt'>): string {
  return `${hoursBetween(s.startAt, s.endAt)} h scheduled`;
}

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
  onGiveAwayInstead,
}: {
  shift: ExchangeShift;
  onProposed: (notice: string) => void;
  onBack: () => void;
  /** Only navigates to the give-away explanation; nothing is sent. */
  onGiveAwayInstead: () => void;
}) {
  const org = useOrg();
  const options = useTradeOptions(shift.id);
  const { error, mutation } = useTradeMutation();
  const interest = useExchangeInterest(shift.id);
  const [picked, setPicked] = useState<TradeOptionDto | null>(null);
  const [visible, setVisible] = useState(INITIAL_VISIBLE);
  const listRef = useRef<HTMLUListElement>(null);
  const revealFrom = useRef<number | null>(null);
  // "See more" removes the pressed button: focus the first card it revealed.
  useEffect(() => {
    if (revealFrom.current === null) return;
    listRef.current
      ?.querySelectorAll<HTMLElement>('button[data-choose]')
      [revealFrom.current]?.focus();
    revealFrom.current = null;
  }, [visible]);
  // While the PUT runs, show the value just chosen; after it, the saved value until the shift
  // prop itself changes (newer server data wins). On an error the prop shows again.
  const { reset: resetInterest, isPending: interestPending } = interest.mutation;
  const pendingRef = useRef(interestPending);
  pendingRef.current = interestPending;
  useEffect(() => {
    // Only a change of the prop resets (never a PUT still in flight).
    if (!pendingRef.current) resetInterest();
  }, [shift.openToExchange, resetInterest]);
  const openToExchange =
    (interestPending ? interest.mutation.variables : interest.mutation.data?.openToExchange) ??
    shift.openToExchange;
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
            <dd className="text-sm text-muted">{scheduledHours(shift)}</dd>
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
            <dd className="text-sm text-muted">{scheduledHours(picked.shift)}</dd>
            <dd className="mt-2">
              <Badge tone={picked.matchType === 'MUTUAL_INTEREST' ? 'brand' : 'neutral'}>
                {MATCH_TYPE_LABELS[picked.matchType]}
              </Badge>
            </dd>
          </div>
        </dl>
        <p className="text-sm text-fg-soft">
          {picked.matchType === 'MUTUAL_INTEREST'
            ? `${picked.ownerName} marked this shift as open to exchange. They still have to accept.`
            : `${picked.ownerName} has not said they want to exchange. They can accept or decline.`}
        </p>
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
            Propose exchange
          </Button>
          <Button variant="ghost" disabled={mutation.isPending} onClick={() => pick(null)}>
            Back to options
          </Button>
        </div>
      </div>
    );
  }

  const empty = options.data?.length === 0;
  const refresh = (
    <RefreshButton pending={options.isFetching} onClick={() => void options.refetch()} />
  );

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
      {options.isError && (
        <p role="alert">{errorMessage(options.error, { context: 'trade-options' })}</p>
      )}
      {/* One Refresh at a time: the empty state carries its own. */}
      {!empty && (error || options.isError) && refresh}
      {empty && (
        <div className="rounded-card border border-dashed border-line p-5 text-center">
          <p className="font-medium">No compatible exchanges right now</p>
          <p className="mt-1 text-sm text-muted">
            No colleague&apos;s shift fits the scheduling rules for both of you. Nothing was changed
            and your shift is still selected.
          </p>
          <div className="mt-4 flex flex-col gap-2">
            {refresh}
            <Button variant="outline" onClick={onGiveAwayInstead}>
              Give this shift away instead
            </Button>
          </div>
        </div>
      )}
      {options.data && options.data.length > 0 && (
        <>
          <h3 className="text-sm font-semibold">Suggested exchanges</h3>
          <ul ref={listRef} className="flex flex-col gap-3">
            {options.data.slice(0, visible).map((o) => {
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
                    <span className="font-semibold tabular-nums">
                      <KeepTimeTogether label={time(o.shift)} />
                    </span>
                    <span className="text-sm text-muted">
                      {o.ownerName} · {o.shift.location ?? 'No location'}
                    </span>
                    <span className="text-sm text-muted">
                      {shiftHours(o.shift.startAt, o.shift.endAt)}
                    </span>
                    <div className="mt-1.5">
                      <Badge tone={o.matchType === 'MUTUAL_INTEREST' ? 'brand' : 'neutral'}>
                        {MATCH_TYPE_LABELS[o.matchType]}
                      </Badge>
                    </div>
                    <ul className="mt-1.5 flex flex-wrap gap-1.5 text-xs text-fg-soft">
                      {tradeReasonLabels(o).map((r) => (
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
                    data-choose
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
          {options.data.length > visible && (
            <Button
              variant="outline"
              className="self-center"
              onClick={() => {
                revealFrom.current = visible;
                setVisible(options.data.length);
              }}
            >
              See {options.data.length - visible} more
            </Button>
          )}
        </>
      )}
      <label className="mt-1 flex min-h-11 items-start gap-3 rounded-card border border-line p-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent">
        <input
          type="checkbox"
          className="mt-0.5 size-5 shrink-0 accent-[var(--color-brand)]"
          checked={openToExchange}
          disabled={interest.mutation.isPending}
          aria-labelledby="exchange-interest-label"
          aria-describedby="exchange-interest-help"
          onChange={(e) => interest.mutation.mutate(e.target.checked)}
        />
        <span className="flex flex-col gap-0.5">
          <span id="exchange-interest-label" className="text-sm font-medium">
            Let colleagues see I&apos;m open to exchanging this shift
          </span>
          <span id="exchange-interest-help" className="text-xs text-muted">
            They see it as a suggestion. Nothing changes until you both agree and a manager
            approves.
          </span>
        </span>
      </label>
      <Feedback error={interest.error} collapse />
      <Button variant="ghost" className="self-center" onClick={onBack}>
        Back
      </Button>
    </div>
  );
}

function RefreshButton({ onClick, pending }: { onClick: () => void; pending: boolean }) {
  return (
    <Button variant="outline" className="self-center" disabled={pending} onClick={onClick}>
      {pending ? 'Refreshing…' : 'Refresh suggestions'}
    </Button>
  );
}

/**
 * On a narrow card the line may wrap after the date, never inside `18:00–23:00` (seen at 375 px:
 * the end time dropped onto its own line).
 */
function KeepTimeTogether({ label }: { label: string }) {
  return label.split(/(\d{2}:\d{2}–\d{2}:\d{2}(?: \(\+1\))?)/).map((part, i) =>
    i % 2 === 1 ? (
      <span key={i} className="whitespace-nowrap">
        {part}
      </span>
    ) : (
      part
    ),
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
