import type {
  TradeDto,
  TradeResolutionReason,
  TradeShiftDto,
  TradeStatus,
} from '@shiftswap/shared';
import type { BadgeTone } from '../../components/ui/badge';

/** Badge text, symbol and tone per status. Text carries the meaning; colour only reinforces it. */
export const TRADE_BADGES: Record<TradeStatus, { label: string; symbol: string; tone: BadgeTone }> =
  {
    PROPOSED: { label: 'Awaiting coworker', symbol: '…', tone: 'brand' },
    PENDING_MANAGER_APPROVAL: { label: 'Awaiting manager', symbol: '…', tone: 'brand' },
    APPROVED: { label: 'Completed', symbol: '✓', tone: 'success' },
    DECLINED: { label: 'Declined', symbol: '✗', tone: 'danger' },
    CANCELLED: { label: 'Cancelled', symbol: '–', tone: 'neutral' },
    REJECTED: { label: 'Rejected', symbol: '✗', tone: 'danger' },
    EXPIRED: { label: 'Expired', symbol: '⌛', tone: 'warning' },
    INVALIDATED: { label: 'No longer valid', symbol: '!', tone: 'warning' },
  };

const NOTHING_SWAPPED = 'Nothing was swapped, both shifts stay as they were.';

const INVALIDATED_REASONS: Partial<Record<TradeResolutionReason, string>> = {
  SHIFT_CHANGED: 'A shift was changed, so this exchange was closed.',
  SHIFT_DELETED: 'A shift was removed, so this exchange was closed.',
  MEMBER_DEACTIVATED: 'One of the people is no longer active, so this exchange was closed.',
  RECHECK_FAILED: 'The exchange no longer fits the scheduling rules, so it was closed.',
};
/** Unknown or missing reason: say nothing we cannot back up. */
const INVALIDATED_FALLBACK = 'This exchange was closed.';

/** Both people, initiator first: `Ana and Ben`. */
export function partiesLabel(t: TradeDto): string {
  return `${t.initiatorName} and ${t.counterpartyName}`;
}

/** The colleague on the other side of the trade, from `membershipId`'s point of view. */
export function otherParty(t: TradeDto, membershipId: string): string {
  return t.initiatorMembershipId === membershipId ? t.counterpartyName : t.initiatorName;
}

export function isCounterparty(t: TradeDto, membershipId: string): boolean {
  return t.counterpartyMembershipId === membershipId;
}

/** False for a manager who opens someone else's trade: the copy then names both people. */
export function isParty(t: TradeDto, membershipId: string): boolean {
  return t.initiatorMembershipId === membershipId || t.counterpartyMembershipId === membershipId;
}

/** DECLINED after the counterparty had agreed: they withdrew their agreement. */
function consentWithdrawn(t: TradeDto): boolean {
  return t.status === 'DECLINED' && t.counterpartyConsentedAt !== null;
}

/** The shift `membershipId` would give away and the one they would get. */
export function viewerSides(
  t: TradeDto,
  membershipId: string,
): { give: TradeShiftDto; get: TradeShiftDto } {
  return isCounterparty(t, membershipId)
    ? { give: t.counterpartyShift, get: t.initiatorShift }
    : { give: t.initiatorShift, get: t.counterpartyShift };
}

/** One plain sentence: where the trade stands and what happens to the shifts. */
export function statusSentence(t: TradeDto, membershipId: string): string {
  if (!isParty(t, membershipId)) return neutralSentence(t);
  const other = otherParty(t, membershipId);
  const asCounterparty = isCounterparty(t, membershipId);
  switch (t.status) {
    case 'PROPOSED':
      return asCounterparty
        ? `${other} asked to exchange shifts with you. Please accept or decline this exact exchange. Shifts do not change until a manager approves.`
        : `Waiting for ${other} to accept or decline. Your shift does not change until a manager approves.`;
    case 'PENDING_MANAGER_APPROVAL':
      return 'Waiting for a manager to approve. Shifts stay as they are until then.';
    case 'APPROVED':
      return 'The exchange is complete. Your schedule has been updated.';
    case 'DECLINED':
      if (consentWithdrawn(t))
        return asCounterparty
          ? `You withdrew your agreement to this exchange. ${NOTHING_SWAPPED}`
          : `${other} withdrew their agreement to this exchange. ${NOTHING_SWAPPED}`;
      return asCounterparty
        ? `You declined this exchange. ${NOTHING_SWAPPED}`
        : `${other} declined this exchange. ${NOTHING_SWAPPED}`;
    case 'CANCELLED':
      return `This exchange was withdrawn. ${NOTHING_SWAPPED}`;
    case 'REJECTED':
      return `A manager rejected this exchange. ${NOTHING_SWAPPED}`;
    case 'EXPIRED':
      return `This exchange expired before it was finished. ${NOTHING_SWAPPED}`;
    case 'INVALIDATED':
      return invalidatedSentence(t);
  }
}

/** The same states for someone who is not part of the trade (a manager): names, no "you". */
function neutralSentence(t: TradeDto): string {
  const who = t.counterpartyName;
  switch (t.status) {
    case 'PROPOSED':
      return `Waiting for ${who} to accept or decline. Shifts do not change until a manager approves.`;
    case 'PENDING_MANAGER_APPROVAL':
      return 'Waiting for a manager to approve. Shifts stay as they are until then.';
    case 'APPROVED':
      return `The exchange is complete. ${partiesLabel(t)} have swapped shifts.`;
    case 'DECLINED':
      return consentWithdrawn(t)
        ? `${who} withdrew their agreement to this exchange. ${NOTHING_SWAPPED}`
        : `${who} declined this exchange. ${NOTHING_SWAPPED}`;
    case 'CANCELLED':
      return `This exchange was withdrawn. ${NOTHING_SWAPPED}`;
    case 'REJECTED':
      return `A manager rejected this exchange. ${NOTHING_SWAPPED}`;
    case 'EXPIRED':
      return `This exchange expired before it was finished. ${NOTHING_SWAPPED}`;
    case 'INVALIDATED':
      return invalidatedSentence(t);
  }
}

/**
 * Whether the viewer still has to work the shift they offered in this trade. Only an approved
 * trade moves a shift; every other state leaves both people on their own shifts.
 */
export function tradeResponsibility(t: TradeDto, membershipId: string): string | null {
  if (!isParty(t, membershipId)) return null;
  if (t.status === 'APPROVED') return 'You now work the shift you received.';
  if (t.status === 'PROPOSED' || t.status === 'PENDING_MANAGER_APPROVAL')
    return 'You are still assigned to your own shift.';
  // A shift was edited, removed or someone left, so the shift itself may have changed too.
  if (t.status === 'INVALIDATED') return 'Check My shifts for your current schedule.';
  return 'Your own shift stayed with you.';
}

/** The viewer is the one who has to answer now. */
export function needsViewerAnswer(t: TradeDto, membershipId: string): boolean {
  return t.status === 'PROPOSED' && isCounterparty(t, membershipId);
}

/** Ended without a swap, and not by the initiator's own withdrawal. */
const RETRYABLE_STATUSES: ReadonlySet<TradeStatus> = new Set([
  'DECLINED',
  'REJECTED',
  'EXPIRED',
  'INVALIDATED',
]);

/**
 * A request the viewer started that ended without a swap and whose shift has not started: they
 * may want to pick another option. Nothing is retried or converted for them.
 */
export function canTryAgain(t: TradeDto, membershipId: string, now = Date.now()): boolean {
  return (
    t.initiatorMembershipId === membershipId &&
    RETRYABLE_STATUSES.has(t.status) &&
    Date.parse(t.initiatorShift.startAt) > now
  );
}

function invalidatedSentence(t: TradeDto): string {
  return `${(t.resolutionReason && INVALIDATED_REASONS[t.resolutionReason]) ?? INVALIDATED_FALLBACK} ${NOTHING_SWAPPED}`;
}
