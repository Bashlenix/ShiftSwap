/**
 * Shared look for native form controls (input, select, textarea).
 * The border uses the `control` token (3.4:1 on the card surface) to meet WCAG 1.4.11.
 */
export const controlClass =
  'w-full rounded-xl border border-control bg-well px-3.5 text-sm text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent aria-[invalid=true]:border-danger disabled:bg-raised';
