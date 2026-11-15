import * as React from 'react';
import { cn } from '../../lib/utils';

// Tinted pills on the dark theme. Text/background pairs are all ≥ 7:1; the border is decorative
// (the text carries the meaning).
const TONES = {
  neutral: 'border-line bg-raised text-fg-soft',
  success: 'border-success-line bg-success-soft text-success',
  warning: 'border-warning-line bg-warning-soft text-warning',
  danger: 'border-danger-line bg-danger-soft text-danger',
  brand: 'border-accent-line bg-accent-soft text-accent',
} as const;

export type BadgeTone = keyof typeof TONES;

export function Badge({
  tone = 'neutral',
  className,
  ...props
}: React.ComponentProps<'span'> & { tone?: BadgeTone }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs leading-none font-medium whitespace-nowrap',
        TONES[tone],
        className,
      )}
      {...props}
    />
  );
}
