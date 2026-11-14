import type { OfferSummaryDto } from '@shiftswap/shared';
import type { BadgeTone } from '../../components/ui/badge';

/** What a request card says about a give-away or a request to take a shift. */
export interface RequestView {
  badge: { label: string; symbol: string; tone: BadgeTone };
  /** Where the request stands and who has to act next. */
  sentence: string;
  /** Whether the viewer has to work the shift. Read from the shift's real assignment. */
  responsibility: string;
  /** Still waiting on someone. */
  active: boolean;
}

const WAITING_COWORKER = { label: 'Awaiting coworker', symbol: '…', tone: 'brand' } as const;
export const WAITING_MANAGER = { label: 'Awaiting manager', symbol: '…', tone: 'brand' } as const;
export const APPROVED = { label: 'Approved', symbol: '✓', tone: 'success' } as const;
const REJECTED = { label: 'Rejected', symbol: '✗', tone: 'danger' } as const;
const CANCELLED = { label: 'Cancelled', symbol: '–', tone: 'neutral' } as const;
const WITHDRAWN = { label: 'Withdrawn', symbol: '–', tone: 'neutral' } as const;
const TAKEN = { label: 'Taken', symbol: '✓', tone: 'success' } as const;
const EXPIRED = { label: 'Expired', symbol: '⌛', tone: 'warning' } as const;
const NOT_SELECTED = { label: 'Not selected', symbol: '–', tone: 'neutral' } as const;
const NO_LONGER_VALID = { label: 'No longer valid', symbol: '!', tone: 'warning' } as const;

const count = (n: number) => (n === 1 ? '1 colleague has' : `${n} colleagues have`);

/** A give-away the viewer started. */
export function giveAwayView(o: OfferSummaryDto, membershipId: string): RequestView {
  const mine = o.shift.assignedMembershipId === membershipId;
  // Finished requests state the outcome; the shift's current assignment is the source of truth.
  const after = mine ? 'This shift stayed yours.' : 'This shift is no longer yours.';
  switch (o.status) {
    case 'OPEN':
      return {
        badge: o.pendingCount > 0 ? WAITING_MANAGER : WAITING_COWORKER,
        sentence:
          o.pendingCount > 0
            ? `${count(o.pendingCount)} asked to take it. A manager decides who gets it.`
            : 'No one has asked to take it yet. It is not guaranteed that someone will.',
        responsibility: 'You are still assigned to this shift until a manager approves.',
        active: true,
      };
    case 'APPROVED':
    case 'FILLED':
      return {
        badge: APPROVED,
        sentence: 'Approved. A colleague has taken over this shift.',
        responsibility: after,
        active: false,
      };
    case 'REJECTED':
      return {
        badge: REJECTED,
        sentence: 'A manager rejected this give-away.',
        responsibility: after,
        active: false,
      };
    case 'CANCELLED':
      return {
        badge: CANCELLED,
        // The API does not say who cancelled it (the owner, a manager, or a shift change).
        sentence: 'This give-away was withdrawn or cancelled.',
        responsibility: after,
        active: false,
      };
    case 'EXPIRED':
      return {
        badge: EXPIRED,
        sentence: 'No one took the shift in time.',
        responsibility: after,
        active: false,
      };
  }
}

/** Why a request to take a shift was not chosen, from how the offer itself ended. */
function notSelectedSentence(o: OfferSummaryDto): string {
  switch (o.status) {
    case 'APPROVED':
    case 'FILLED':
      return 'A manager chose another colleague.';
    case 'REJECTED':
      return 'A manager rejected the give-away.';
    case 'CANCELLED':
      return 'The offer was withdrawn.';
    case 'EXPIRED':
      return 'The offer expired before a manager decided.';
    default:
      return 'You were not selected.';
  }
}

/** A shift the viewer asked to take (a colleague's give-away) or took (an open shift). */
export function takeView(o: OfferSummaryDto, membershipId: string): RequestView {
  const mine = o.shift.assignedMembershipId === membershipId;
  const unchanged = 'Nothing changed in your schedule.';
  switch (o.myAcceptanceStatus) {
    case 'PENDING':
      // The server closes pending requests when an offer ends; never show one as still waiting.
      if (o.status !== 'OPEN')
        return {
          badge: NOT_SELECTED,
          sentence: notSelectedSentence(o),
          responsibility: unchanged,
          active: false,
        };
      return {
        badge: WAITING_MANAGER,
        sentence: 'A manager decides who gets this shift.',
        responsibility: 'This is not your shift yet.',
        active: true,
      };
    case 'SELECTED':
      return {
        // Nobody approves an open shift: it is taken at once.
        badge: o.kind === 'OPEN_SHIFT' ? TAKEN : APPROVED,
        sentence: o.kind === 'OPEN_SHIFT' ? 'You took this open shift.' : 'A manager approved you.',
        responsibility: mine
          ? 'This shift is on your schedule.'
          : 'This shift has since left your schedule.',
        active: false,
      };
    case 'NOT_SELECTED':
      return {
        badge: NOT_SELECTED,
        sentence: notSelectedSentence(o),
        responsibility: unchanged,
        active: false,
      };
    case 'INVALIDATED':
      return {
        badge: NO_LONGER_VALID,
        sentence:
          'The shift or your schedule changed, so this request was closed. You can ask again under Find extra shifts if it is still listed.',
        responsibility: unchanged,
        active: false,
      };
    case 'WITHDRAWN':
    case null:
      return {
        badge: WITHDRAWN,
        sentence: 'You withdrew this request.',
        responsibility: unchanged,
        active: false,
      };
  }
}
