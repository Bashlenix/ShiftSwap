import type {
  NotificationPayload,
  NotificationType,
  TradeCheck,
  TradeDto,
  TradeResolutionReason,
  TradeStatus,
} from '@shiftswap/shared';
import type { AuditService } from '../audit/audit.service';
import type { Prisma, TradeRequest } from '../generated/prisma/client';
import { EligibilityLoader } from '../matching/eligibility-loader';
import type { NotificationsService } from '../notifications/notifications.service';
import { lockOpenOffersOf, lockShifts } from '../offers/offer-locks';
import type { OrgContext } from '../tenancy/org-context.decorator';
import { lockMemberships } from './trade-locks';
import { notifyTrade, type TradeForNotice } from './trade-notifications';
import { matchParties, notFound, toSideCheck, type TradeParties } from './trade-rules';
import {
  shiftWithSkills,
  toDto,
  tradeInclude,
  tradeSnapshot,
  withNames,
  type TradeRow,
  type TradeWithNames,
} from './trade-views';

/*
 * Database steps shared by TradesService and TradeApprovalService. Callers own the transaction;
 * only `lockTradeParties` takes locks.
 */

type Tx = Prisma.TransactionClient;

/**
 * For a trade already locked by the caller: locks the open offers of both shifts -> both shifts
 * -> both parties' memberships (global order trade_requests -> offers -> shifts -> memberships,
 * one statement per table, org-scoped, ascending id), then reports whether both shifts are
 * still as agreed and how many OPEN offers they have (re-read under the shift locks).
 */
export async function lockTradeParties(tx: Tx, org: OrgContext, trade: TradeRequest) {
  const shiftIds = [trade.initiatorShiftId, trade.counterpartyShiftId];
  await lockOpenOffersOf(tx, org.orgId, shiftIds);
  await lockShifts(tx, org.orgId, shiftIds);
  const shifts = await tx.shift.findMany({
    where: { id: { in: shiftIds }, organizationId: org.orgId },
    include: shiftWithSkills,
  });
  await lockMemberships(tx, org.orgId, [
    trade.initiatorMembershipId,
    trade.counterpartyMembershipId,
  ]);
  const openOffers = await tx.offer.count({
    where: { organizationId: org.orgId, shiftId: { in: shiftIds }, status: 'OPEN' },
  });
  return { match: matchParties(trade, shifts), openOffers, shifts };
}

/**
 * Both final schedules: the initiator against the counterparty's shift with their own shift
 * removed, and vice versa. One loader call per side (each person's week around the shift they
 * receive). Read-only.
 */
export async function recheckTrade(
  loader: EligibilityLoader,
  db: Tx,
  org: OrgContext,
  t: TradeParties,
): Promise<TradeCheck> {
  const toInitiator = EligibilityLoader.toTargetShift(t.counterpartyShift);
  const toCounterparty = EligibilityLoader.toTargetShift(t.initiatorShift);
  const a = await loader.load(db, org, toInitiator, [t.initiatorMembershipId]);
  const b = await loader.load(db, org, toCounterparty, [t.counterpartyMembershipId]);
  const initiator = toSideCheck(a.get(t.initiatorMembershipId), t.initiatorShift.id, toInitiator);
  const counterparty = toSideCheck(
    b.get(t.counterpartyMembershipId),
    t.counterpartyShift.id,
    toCounterparty,
  );
  return { initiator, counterparty, ready: initiator.eligible && counterparty.eligible };
}

/** A terminal transition and what it stores (APPROVED has no resolution reason). */
export interface TradeResolution {
  status: Extract<TradeStatus, 'APPROVED' | 'DECLINED' | 'CANCELLED' | 'REJECTED' | 'INVALIDATED'>;
  reason?: TradeResolutionReason;
  audit:
    | 'trade.approved'
    | 'trade.declined'
    | 'trade.cancelled'
    | 'trade.rejected'
    | 'trade.invalidated';
}

/**
 * Moves a locked trade to a terminal state (resolvedBy = the caller, version + 1) and audits it.
 * The caller has already checked the transition. Never touches shift assignments.
 */
export async function resolveTrade(
  tx: Tx,
  audit: AuditService,
  org: OrgContext,
  trade: TradeRequest,
  r: TradeResolution,
  now: Date,
  metadata?: Record<string, unknown>,
): Promise<TradeRow> {
  const after = await tx.tradeRequest.update({
    where: { id: trade.id },
    data: {
      status: r.status,
      resolutionReason: r.reason ?? null,
      resolvedByMembershipId: org.membershipId,
      resolvedAt: now,
      version: { increment: 1 },
    },
    include: tradeInclude,
  });
  await audit.record(tx, {
    orgId: org.orgId,
    actorMembershipId: org.membershipId,
    action: r.audit,
    entityType: 'trade',
    entityId: trade.id,
    before: tradeSnapshot(trade),
    after: tradeSnapshot(after),
    ...(metadata ? { metadata } : {}),
  });
  return after;
}

/** TRADE_* notifications in the caller's org, caused by the calling member (who is dropped). */
export function notifyTradeAs(
  notifications: NotificationsService,
  tx: Tx,
  org: OrgContext,
  type: NotificationType,
  trade: TradeForNotice,
  to: Parameters<typeof notifyTrade>[5],
  extra: Pick<NotificationPayload, 'tradeReason'> = {},
): Promise<void> {
  return notifyTrade(notifications, tx, org.orgId, type, trade, to, org.membershipId, extra);
}

/** The trade with names (org-scoped; foreign or missing ids are NOT_FOUND). */
export async function findTrade(
  db: Pick<Tx, 'tradeRequest'>,
  org: OrgContext,
  tradeId: string,
): Promise<TradeWithNames> {
  const row = await db.tradeRequest.findFirst({
    where: { id: tradeId, organizationId: org.orgId },
    include: withNames,
  });
  if (!row) throw notFound();
  return row;
}

export async function findTradeDto(
  db: Pick<Tx, 'tradeRequest'>,
  org: OrgContext,
  tradeId: string,
): Promise<TradeDto> {
  return toDto(await findTrade(db, org, tradeId));
}
