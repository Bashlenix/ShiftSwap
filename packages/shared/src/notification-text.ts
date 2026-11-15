import type { NotificationDto, NotificationNames } from './notifications';
import { formatShiftTime } from './format';

const FALLBACK = 'You have a new notification.';

type Slot = keyof NotificationNames;

/**
 * Named copy with a generic fallback: if any name the named form needs is missing, the whole
 * fallback is used, never a mix of the two.
 */
function pick(
  names: NotificationNames,
  need: Slot[],
  named: (name: Required<NotificationNames>) => string,
  fallback: string,
): string {
  if (need.some((slot) => !names[slot])) return fallback;
  return named(names as Required<NotificationNames>);
}

/** Plain-English text for a notification; never throws, unknown shapes get the fallback. */
export function notificationText(
  n: Pick<NotificationDto, 'type' | 'payload'> & { names?: NotificationNames },
  timezone: string,
): string {
  const { shiftStartAt, shiftEndAt, role, reason, kind, actorMembershipId, subjectMembershipId } =
    n.payload ?? {};
  if (n.type.startsWith('TRADE_')) return tradeText(n, timezone);
  const names = n.names ?? {};
  if (n.type === 'MEMBER_DEACTIVATED') {
    // Account deletion (FR-23): the member deactivated themselves; never "X deactivated X".
    if (actorMembershipId && actorMembershipId === subjectMembershipId)
      return 'A member deleted their account. Their future shifts were reposted as open shifts.';
    return pick(
      names,
      ['actor', 'subject'],
      (x) =>
        `${x.actor} deactivated ${x.subject}. Their future shifts were reposted as open shifts.`,
      'A member was deactivated. Their future shifts were reposted as open shifts.',
    );
  }
  if (!shiftStartAt || !shiftEndAt) return FALLBACK;
  let time: string;
  try {
    time = formatShiftTime(shiftStartAt, shiftEndAt, timezone);
  } catch {
    return FALLBACK;
  }
  switch (n.type) {
    case 'OFFER_CREATED':
      if (role === 'eligible') {
        if (kind === 'OPEN_SHIFT') return `New open shift: ${time}.`;
        return pick(
          names,
          ['owner'],
          (x) => `${x.owner} is offering their shift ${time}.`,
          `New shift available: ${time}.`,
        );
      }
      if (role === 'manager')
        return pick(
          names,
          ['owner'],
          (x) => `${x.owner} offered their shift ${time}.`,
          `A shift was offered: ${time}.`,
        );
      return FALLBACK;
    case 'ACCEPTANCE_RECEIVED':
      if (role === 'owner')
        return pick(
          names,
          ['actor'],
          (x) => `${x.actor} accepted your offer for ${time}.`,
          `Someone accepted your offer for ${time}.`,
        );
      if (role === 'manager')
        return pick(
          names,
          ['actor', 'owner'],
          (x) => `${x.actor} accepted ${x.owner}'s offer for ${time}.`,
          `Someone accepted the offer for ${time}.`,
        );
      return FALLBACK;
    case 'OFFER_APPROVED':
      if (role === 'selected')
        return pick(
          names,
          ['actor', 'owner'],
          (x) => `${x.actor} approved you for ${x.owner}'s shift ${time}.`,
          `You got the shift ${time}.`,
        );
      if (role === 'owner')
        return pick(
          names,
          ['actor', 'selected'],
          (x) => `${x.actor} approved ${x.selected} to take your shift ${time}.`,
          `Your offer for ${time} was approved.`,
        );
      if (role === 'notSelected')
        return pick(
          names,
          ['owner', 'selected'],
          (x) => `${x.owner}'s shift ${time} went to ${x.selected}.`,
          `The shift ${time} went to someone else.`,
        );
      return FALLBACK;
    case 'OFFER_REJECTED':
      if (role === 'owner')
        return pick(
          names,
          ['actor'],
          (x) => `${x.actor} rejected your offer for ${time}. You keep the shift.`,
          `Your offer for ${time} was rejected.`,
        );
      if (role === 'candidate')
        return pick(
          names,
          ['actor', 'owner'],
          (x) => `${x.actor} rejected ${x.owner}'s offer for ${time}.`,
          `The offer for ${time} was rejected.`,
        );
      return FALLBACK;
    case 'OFFER_EXPIRED':
      if (role === 'owner') return `Your offer for ${time} expired. You keep the shift.`;
      if (role === 'manager') {
        if (kind === 'OPEN_SHIFT') return `The open shift ${time} expired unfilled.`;
        return pick(
          names,
          ['owner'],
          (x) => `${x.owner}'s offer for ${time} expired without a taker.`,
          `The offer for ${time} expired.`,
        );
      }
      return FALLBACK;
    case 'ACCEPTANCE_INVALIDATED':
      if (reason === 'RECHECK_FAILED')
        return pick(
          names,
          ['owner'],
          (x) => `You can no longer take ${x.owner}'s shift ${time}.`,
          `You can no longer take the shift ${time}.`,
        );
      // The give-away was cancelled (SDD §17); its shift may have been reposted as open.
      if (reason === 'OWNER_DEACTIVATED')
        return pick(
          names,
          ['owner'],
          (x) =>
            `${x.owner}'s offer for ${time} was cancelled. Look under Find extra shifts if you still want it.`,
          `The offer for ${time} was cancelled. Look under Find extra shifts if you still want it.`,
        );
      return pick(
        names,
        ['owner'],
        (x) => `${x.owner}'s shift ${time} changed. Ask for this shift again if you still want it.`,
        `The shift ${time} changed. Ask for this shift again if you still want it.`,
      );
    case 'OPEN_SHIFT_FILLED':
      if (role === 'selected') return `You took the open shift ${time}.`;
      if (role === 'manager')
        return pick(
          names,
          ['actor'],
          (x) => `${x.actor} took the open shift ${time}.`,
          `The open shift ${time} was filled.`,
        );
      return FALLBACK;
    default:
      return FALLBACK;
  }
}

/**
 * Why a trade was invalidated, as a clause (`tradeReason`); undefined for a missing or unknown
 * code, which then gets the neutral copy. Same meaning as the web INVALIDATED_REASONS.
 */
function invalidatedBecause(reason: unknown): string | undefined {
  switch (reason) {
    case 'SHIFT_CHANGED':
      return 'a shift was changed';
    case 'SHIFT_DELETED':
      return 'a shift was removed';
    case 'MEMBER_DEACTIVATED':
      return 'one of the people is no longer active';
    case 'RECHECK_FAILED':
      return 'it no longer fits the scheduling rules';
    default:
      return undefined;
  }
}

/**
 * TRADE_* copy. For a trade person `shift*` is the shift they give and `incoming*` the one they
 * get; for a manager `shift*` is the initiator's shift and `incoming*` the counterparty's.
 */
function tradeText(
  n: Pick<NotificationDto, 'type' | 'payload'> & { names?: NotificationNames },
  timezone: string,
): string {
  const p = n.payload ?? {};
  const names = n.names ?? {};
  if (!p.shiftStartAt || !p.shiftEndAt || !p.incomingShiftStartAt || !p.incomingShiftEndAt)
    return FALLBACK;
  let give: string;
  let get: string;
  try {
    give = formatShiftTime(p.shiftStartAt, p.shiftEndAt, timezone);
    get = formatShiftTime(p.incomingShiftStartAt, p.incomingShiftEndAt, timezone);
  } catch {
    return FALLBACK;
  }
  const other: Slot = p.role === 'initiator' ? 'counterparty' : 'initiator';
  const pair = `your shift ${give} for ${get}`;
  const because = invalidatedBecause(p.tradeReason);
  const noLonger = because ? `is no longer possible because ${because}` : 'is no longer possible';
  if (p.role === 'manager') {
    const both = `${give} ↔ ${get}`;
    switch (n.type) {
      case 'TRADE_ACCEPTED':
        return pick(
          names,
          ['initiator', 'counterparty'],
          (x) =>
            `${x.initiator} and ${x.counterparty} want to exchange shifts (${both}). Please review.`,
          `Two colleagues want to exchange shifts (${both}). Please review.`,
        );
      case 'TRADE_DECLINED':
        // Managers only get this when the counterparty withdrew the consent they had given.
        return pick(
          names,
          ['counterparty'],
          (x) =>
            `${x.counterparty} withdrew their agreement to the exchange waiting for review (${both}). Nothing was swapped.`,
          `A shift exchange waiting for review (${both}) was withdrawn. Nothing was swapped.`,
        );
      case 'TRADE_INVALIDATED':
        return `A shift exchange waiting for review (${both}) ${noLonger}.`;
      case 'TRADE_EXPIRED':
        return `A shift exchange waiting for review (${both}) expired.`;
      case 'TRADE_CANCELLED':
        return `A shift exchange waiting for review (${both}) was withdrawn.`;
      default:
        return FALLBACK;
    }
  }
  if (p.role !== 'initiator' && p.role !== 'counterparty') return FALLBACK;
  switch (n.type) {
    case 'TRADE_PROPOSED':
      return pick(
        names,
        ['initiator'],
        (x) => `${x.initiator} asks to exchange ${pair}.`,
        `A colleague asks to exchange ${pair}.`,
      );
    case 'TRADE_ACCEPTED':
      return pick(
        names,
        ['counterparty'],
        (x) => `${x.counterparty} agreed to exchange ${pair}. A manager decides next.`,
        `Your colleague agreed to exchange ${pair}. A manager decides next.`,
      );
    case 'TRADE_DECLINED':
      return pick(
        names,
        ['counterparty'],
        (x) => `${x.counterparty} declined to exchange ${pair}. You keep your shift.`,
        `Your exchange request (${give} for ${get}) was declined. You keep your shift.`,
      );
    case 'TRADE_CANCELLED':
      return pick(
        names,
        [other],
        (x) => `${x[other]} withdrew the exchange of ${pair}. You keep your shift.`,
        `The exchange of ${pair} was withdrawn. You keep your shift.`,
      );
    case 'TRADE_APPROVED':
      return `Exchange approved: you now work ${get} instead of ${give}.`;
    case 'TRADE_REJECTED':
      return `A manager rejected the exchange of ${pair}. You keep your shift.`;
    case 'TRADE_EXPIRED':
      return `The exchange of ${pair} expired. You keep your shift.`;
    case 'TRADE_INVALIDATED':
      return `The exchange of ${pair} ${noLonger}. You keep your shift.`;
    default:
      return FALLBACK;
  }
}
