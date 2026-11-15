import { ArrowLeftRight } from 'lucide-react';
import { cn } from '../lib/utils';

/** The "ShiftSwap" wordmark. `compact` keeps only the mark on phones (the name stays readable). */
export function Wordmark({
  compact = false,
  className,
}: {
  compact?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-2.5 text-lg font-semibold tracking-tight',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="grid size-8 shrink-0 place-items-center rounded-[0.65rem] bg-brand text-on-brand"
      >
        <ArrowLeftRight className="size-4" />
      </span>
      <span className={cn(compact && 'sr-only sm:not-sr-only')}>ShiftSwap</span>
    </span>
  );
}
