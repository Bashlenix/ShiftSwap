import type { NotificationPayload, NotificationType } from '@shiftswap/shared';
import type { Prisma } from '../generated/prisma/client';
import type { NotificationsService } from '../notifications/notifications.service';

type Tx = Prisma.TransactionClient;
type TradeRole = 'initiator' | 'counterparty' | 'manager';

interface TradeShiftTimes {
  startAt: Date;
  endAt: Date;
}

export interface TradeForNotice {
  id: string;
  initiatorMembershipId: string;
  counterpartyMembershipId: string;
  initiatorShift: TradeShiftTimes;
  counterpartyShift: TradeShiftTimes;
}

/**
 * Payload for one recipient role: IDs and scheduling fields only. `shift*` is the shift the
 * recipient gives (managers: the initiator's), `incoming*` the one they would receive.
 */
export function tradePayload(
  trade: TradeForNotice,
  role: TradeRole,
  extra: Pick<NotificationPayload, 'tradeReason'> = {},
): NotificationPayload {
  const gives = role === 'counterparty' ? trade.counterpartyShift : trade.initiatorShift;
  const gets = role === 'counterparty' ? trade.initiatorShift : trade.counterpartyShift;
  return {
    tradeId: trade.id,
    initiatorMembershipId: trade.initiatorMembershipId,
    counterpartyMembershipId: trade.counterpartyMembershipId,
    role,
    shiftStartAt: gives.startAt.toISOString(),
    shiftEndAt: gives.endAt.toISOString(),
    incomingShiftStartAt: gets.startAt.toISOString(),
    incomingShiftEndAt: gets.endAt.toISOString(),
    ...extra,
  };
}

/**
 * Writes one TRADE_* notification per recipient. Groups are applied in the order initiator,
 * counterparty, manager; a person named twice (e.g. a manager who is also a party) gets ONE row
 * with the first role. The actor is dropped by NotificationsService.
 */
export async function notifyTrade(
  notifications: NotificationsService,
  tx: Tx,
  orgId: string,
  type: NotificationType,
  trade: TradeForNotice,
  to: { initiator?: boolean; counterparty?: boolean; managers?: readonly string[] },
  actorMembershipId: string | null,
  extra: Pick<NotificationPayload, 'tradeReason'> = {},
): Promise<void> {
  const groups: [TradeRole, readonly string[]][] = [
    ['initiator', to.initiator ? [trade.initiatorMembershipId] : []],
    ['counterparty', to.counterparty ? [trade.counterpartyMembershipId] : []],
    ['manager', to.managers ?? []],
  ];
  const seen = new Set<string>();
  for (const [role, ids] of groups) {
    const fresh = ids.filter((id) => !seen.has(id));
    fresh.forEach((id) => seen.add(id));
    if (fresh.length === 0) continue;
    await notifications.notify(
      tx,
      orgId,
      fresh,
      type,
      tradePayload(trade, role, extra),
      actorMembershipId,
    );
  }
}
