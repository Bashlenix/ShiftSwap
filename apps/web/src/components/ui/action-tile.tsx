import { ChevronRight, type LucideIcon } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Link } from 'react-router';
import { cn } from '../../lib/utils';

/**
 * A large tappable tile: icon, short title, one line of explanation. The control (a link or a
 * button) holds only the title, so its visible text is its accessible name and the explanation
 * is its description; a stretched `::after` makes the whole tile the tap target.
 * `stacked` puts the icon above the text (two tiles side by side); otherwise it is a row.
 */
export function ActionTile({
  icon: Icon,
  title,
  text,
  to,
  onClick,
  stacked = false,
}: {
  icon: LucideIcon;
  title: string;
  text: ReactNode;
  to?: string;
  onClick?: () => void;
  stacked?: boolean;
}) {
  const id = useId();
  const control =
    'inline-flex min-h-11 items-center text-left font-semibold tracking-tight outline-none after:absolute after:inset-0 after:rounded-card';
  return (
    <div
      className={cn(
        'relative flex gap-3 rounded-card border border-line bg-surface p-4 motion-safe:transition-colors hover:border-control hover:bg-raised has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent',
        stacked ? 'min-h-32 flex-col gap-1' : 'min-h-16 items-center',
      )}
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-raised text-fg">
        <Icon aria-hidden="true" className="size-5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        {to ? (
          <Link to={to} aria-describedby={id} className={control}>
            {title}
          </Link>
        ) : (
          <button type="button" aria-describedby={id} onClick={onClick} className={control}>
            {title}
          </button>
        )}
        <span id={id} className="-mt-2 text-sm text-muted">
          {text}
        </span>
      </span>
      {!stacked && <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />}
    </div>
  );
}
