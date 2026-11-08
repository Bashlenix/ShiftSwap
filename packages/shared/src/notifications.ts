import type { OfferKind } from './offers';
import type { TradeResolutionReason } from './trades';

export const NOTIFICATION_TYPES = [
  'OFFER_CREATED',
  'ACCEPTANCE_RECEIVED',
  'OFFER_APPROVED',
  'OFFER_REJECTED',
  'OFFER_EXPIRED',
  'ACCEPTANCE_INVALIDATED',
  'OPEN_SHIFT_FILLED',
  'MEMBER_DEACTIVATED',
  'TRADE_PROPOSED',
  'TRADE_ACCEPTED',
  'TRADE_DECLINED',
  'TRADE_CANCELLED',
  'TRADE_APPROVED',
  'TRADE_REJECTED',
  'TRADE_EXPIRED',
  'TRADE_INVALIDATED',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** IDs, scheduling fields, kind and role only: no names or free text. */
export interface NotificationPayload {
  offerId?: string;
  shiftId?: string;
  shiftStartAt?: string;
  shiftEndAt?: string;
  kind?: OfferKind;
  role?:
    | 'owner'
    | 'candidate'
    | 'selected'
    | 'notSelected'
    | 'manager'
    | 'eligible'
    | 'initiator'
    | 'counterparty';
  /** Why an ACCEPTANCE_INVALIDATED happened when the offer itself is gone (a code, not text). */
  reason?: 'OWNER_DEACTIVATED' | 'RECHECK_FAILED';
  /** Who caused the event. Absent when the system did (expiry). */
  actorMembershipId?: string;
  /** The give-away's original owner. Absent for open shifts. */
  ownerMembershipId?: string;
  /** The member an approval selected (OFFER_APPROVED only). */
  selectedMembershipId?: string;
  /** The member the event is about (MEMBER_DEACTIVATED only). */
  subjectMembershipId?: string;
  /** TRADE_*: the trade, both people, and the shift the recipient would receive. For a trade
   *  person `shiftStartAt/EndAt` is the shift they give; for a manager, the initiator's shift. */
  tradeId?: string;
  initiatorMembershipId?: string;
  counterpartyMembershipId?: string;
  incomingShiftStartAt?: string;
  incomingShiftEndAt?: string;
  /** TRADE_INVALIDATED: why (a code). */
  tradeReason?: Extract<
    TradeResolutionReason,
    'SHIFT_CHANGED' | 'SHIFT_DELETED' | 'MEMBER_DEACTIVATED' | 'RECHECK_FAILED'
  >;
}

/** Current display names for the IDs in a payload; a key is missing when its ID is missing or unknown. */
export interface NotificationNames {
  actor?: string;
  owner?: string;
  selected?: string;
  subject?: string;
  initiator?: string;
  counterparty?: string;
}

export interface NotificationDto {
  id: string;
  type: NotificationType;
  payload: NotificationPayload;
  names: NotificationNames;
  readAt: string | null;
  createdAt: string;
}

/** Types that are also emailed; MEMBER_DEACTIVATED stays in-app only. */
export const EMAIL_NOTIFICATION_TYPES: readonly NotificationType[] = NOTIFICATION_TYPES.filter(
  (t) => t !== 'MEMBER_DEACTIVATED',
);

/** App path (no origin) a notification should open. */
export function notificationPath(
  orgId: string,
  n: Pick<NotificationDto, 'type' | 'payload'>,
): string {
  const base = `/orgs/${orgId}`;
  if (n.type.startsWith('TRADE_')) {
    if (n.payload?.role === 'manager') return `${base}/review`;
    return n.payload?.tradeId ? `${base}/me/trades/${n.payload.tradeId}` : `${base}/me/trades`;
  }
  if (n.payload?.role === 'manager')
    return n.payload.offerId ? `${base}/review/${n.payload.offerId}` : `${base}/review`;
  switch (n.type) {
    case 'OFFER_CREATED':
    case 'ACCEPTANCE_INVALIDATED':
      // Open that one offer; it may be gone (taken, expired), the page says so then.
      return n.payload?.offerId ? `${base}/offers/${n.payload.offerId}` : `${base}/offers`;
    case 'OFFER_APPROVED':
    case 'OFFER_REJECTED':
    case 'OFFER_EXPIRED':
    case 'ACCEPTANCE_RECEIVED':
    case 'OPEN_SHIFT_FILLED':
      return `${base}/me/shifts`;
    default:
      return `${base}/notifications`;
  }
}
