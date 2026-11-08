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
import type { PrismaService } from '../prisma/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import { lockOpenOffersOf, lockShifts } from '../offers/offer-locks';
import type { OrgContext } from '../tenancy/org-context.decorator';
import { activeTradesOfShiftsWhere, lockMemberships } from './trade-locks';
import { notifyTrade, type TradeForNotice } from './trade-notifications';
import { expired, matchParties, notFound, toSideCheck, type TradeParties } from './trade-rules';
import { assertTradeTransition, isActiveTrade } from './trade-state';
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
 * What already holds these shifts: active trades on either side (with the fields a replay check
 * needs) and the number of OPEN offers. Plain reads, org-scoped; callers that need them
 * authoritative read them under the locks.
 */
export async function shiftHolds(
  db: Pick<Tx, 'tradeRequest' | 'offer'>,
  orgId: string,
  shiftIds: string[],
) {
  const active = await db.tradeRequest.findMany({
    where: activeTradesOfShiftsWhere(orgId, shiftIds),
    select: {
      id: true,
      initiatorShiftId: true,
      counterpartyShiftId: true,
      initiatorMembershipId: true,
    },
  });
  const openOffers = await db.offer.count({
    where: { organizationId: orgId, shiftId: { in: shiftIds }, status: 'OPEN' },
  });
  return { active, openOffers, held: active.length > 0 || openOffers > 0 };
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

/** Who resolves a trade: an org and the acting member (null = the system). */
export interface TradeActor {
  orgId: string;
  membershipId: string | null;
}

/**
 * Moves a locked trade to a terminal state (resolvedBy = the actor, version + 1) and audits it.
 * The caller has already checked the transition. Never touches shift assignments.
 */
export async function resolveTrade(
  tx: Tx,
  audit: AuditService,
  org: TradeActor,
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

/** Why an active trade can no longer happen; also the `tradeReason` of TRADE_INVALIDATED. */
export type InvalidationReason = NonNullable<NotificationPayload['tradeReason']>;

/**
 * Active -> INVALIDATED for a trade locked by the caller (resolvedBy = the actor, null for the
 * system), audited as `trade.invalidated` with the reason plus `metadata`. Both parties are told
 * with the reason, the managers too if it was PENDING; the actor is dropped. Assignments stay
 * as they are, and no offer is created or changed.
 */
export async function invalidateTrade(
  tx: Tx,
  audit: AuditService,
  notifications: NotificationsService,
  actor: TradeActor,
  trade: TradeRequest,
  reason: InvalidationReason,
  now: Date,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  assertTradeTransition(trade.status, 'INVALIDATED');
  const after = await resolveTrade(
    tx,
    audit,
    actor,
    trade,
    { status: 'INVALIDATED', reason, audit: 'trade.invalidated' },
    now,
    { reason, ...metadata },
  );
  const wasPending = trade.status === 'PENDING_MANAGER_APPROVAL';
  await notifyTrade(
    notifications,
    tx,
    actor.orgId,
    'TRADE_INVALIDATED',
    after,
    {
      initiator: true,
      counterparty: true,
      managers: wasPending ? await notifications.managerIds(tx, actor.orgId) : [],
    },
    actor.membershipId,
    { tradeReason: reason },
  );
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

/**
 * System expiry of one locked, active trade: EXPIRED / reason EXPIRED, resolvedBy null, audited
 * as `trade.expired` with no actor. Both parties are told (nobody is dropped as the actor), and
 * the managers too if it was PENDING. Never touches shift assignments or creates offers.
 */
export async function expireTrade(
  tx: Tx,
  audit: AuditService,
  notifications: NotificationsService,
  trade: TradeRequest,
  now: Date,
  managersByOrg: Map<string, string[]> = new Map(),
): Promise<void> {
  assertTradeTransition(trade.status, 'EXPIRED');
  const after = await tx.tradeRequest.update({
    where: { id: trade.id },
    data: {
      status: 'EXPIRED',
      resolutionReason: 'EXPIRED',
      resolvedByMembershipId: null,
      resolvedAt: now,
      version: { increment: 1 },
    },
    include: tradeInclude,
  });
  await audit.record(tx, {
    orgId: trade.organizationId,
    actorMembershipId: null,
    action: 'trade.expired',
    entityType: 'trade',
    entityId: trade.id,
    before: tradeSnapshot(trade),
    after: tradeSnapshot(after),
  });
  let managers: string[] = [];
  if (trade.status === 'PENDING_MANAGER_APPROVAL') {
    const cached = managersByOrg.get(trade.organizationId);
    managers = cached ?? (await notifications.managerIds(tx, trade.organizationId));
    managersByOrg.set(trade.organizationId, managers);
  }
  await notifyTrade(
    notifications,
    tx,
    trade.organizationId,
    'TRADE_EXPIRED',
    after,
    {
      initiator: true,
      counterparty: true,
      managers,
    },
    null,
  );
}

/** Returned from a transaction callback to say "the trade is EXPIRED"; see `runExpiring`. */
export const TRADE_IS_EXPIRED = Symbol('trade-is-expired');

/**
 * Runs a trade action's transaction and, AFTER it committed, answers TRADE_EXPIRED when the
 * callback returned TRADE_IS_EXPIRED. Throwing inside the callback would roll back the expiry
 * write, so every action goes through here and none can forget the trailing throw.
 */
export async function runExpiring<T>(
  prisma: Pick<PrismaService, '$transaction'>,
  fn: (tx: Tx) => Promise<T | typeof TRADE_IS_EXPIRED>,
): Promise<T> {
  const result = await prisma.$transaction(fn);
  if (result === TRADE_IS_EXPIRED) throw expired();
  return result;
}

/**
 * Lazy expiry check for a trade locked by the caller; run it before any other state check
 * (also before idempotent-repeat shortcuts, so a due trade never answers a stale 200).
 * Returns true when the trade is EXPIRED: it was already (nothing written) or was active and
 * past `expiresAt` and has just been flipped. The caller then returns TRADE_IS_EXPIRED from
 * its transaction. Returns false for a live or non-expirable (terminal) trade.
 */
export async function expireOrFlagIfExpired(
  tx: Tx,
  audit: AuditService,
  notifications: NotificationsService,
  trade: TradeRequest,
  now: Date,
): Promise<boolean> {
  if (trade.status === 'EXPIRED') return true;
  if (!isActiveTrade(trade.status) || now < trade.expiresAt) return false;
  await expireTrade(tx, audit, notifications, trade, now);
  return true;
}
