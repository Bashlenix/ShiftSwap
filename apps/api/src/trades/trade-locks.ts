import { ACTIVE_TRADE_STATUSES } from '@shiftswap/shared';
import { DomainError } from '../common/domain-error';
import type { Prisma, TradeRequest } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

/*
 * Row locks for direct trades. Each lock is scoped by organization_id, so a foreign-org id looks
 * like a missing one (404). Global lock order: trade_requests -> invites -> offers -> shifts ->
 * memberships. Only valid inside `prisma.$transaction`. Active = ACTIVE_TRADE_STATUSES.
 * Locks select ids only; the rows are then loaded through Prisma in the same transaction.
 */

/** ACTIVE_TRADE_STATUSES as a mutable list, for Prisma `in` filters and raw `ANY(...)`. */
export const ACTIVE_STATUSES = [...ACTIVE_TRADE_STATUSES];

async function loadLocked(tx: Tx, ids: string[]): Promise<TradeRequest[]> {
  if (ids.length === 0) return [];
  return tx.tradeRequest.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } });
}

/** Org-scoped where-clause for active trades; spread it and add the shift or member filter. */
export function activeTradeWhere(orgId: string) {
  return {
    organizationId: orgId,
    status: { in: ACTIVE_STATUSES },
  } satisfies Prisma.TradeRequestWhereInput;
}

/** Active trades touching any of the shifts, on either side. */
export function activeTradesOfShiftsWhere(
  orgId: string,
  shiftIds: string[],
): Prisma.TradeRequestWhereInput {
  return {
    ...activeTradeWhere(orgId),
    OR: [{ initiatorShiftId: { in: shiftIds } }, { counterpartyShiftId: { in: shiftIds } }],
  };
}

/** Active trades where the member is initiator or counterparty. */
export function activeTradesOfMemberWhere(
  orgId: string,
  membershipId: string,
): Prisma.TradeRequestWhereInput {
  return {
    ...activeTradeWhere(orgId),
    OR: [{ initiatorMembershipId: membershipId }, { counterpartyMembershipId: membershipId }],
  };
}

/** Plain (unlocked) read: ids of the active trades touching any of the shifts, ascending. */
export async function activeTradeIdsOf(
  tx: Tx,
  orgId: string,
  shiftIds: string[],
): Promise<string[]> {
  const ids = [...new Set(shiftIds)];
  if (ids.length === 0) return [];
  const rows = await tx.tradeRequest.findMany({
    where: activeTradesOfShiftsWhere(orgId, ids),
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  return rows.map((r) => r.id);
}

/** Plain (unlocked) read: ids of the member's active trades, ascending. */
export async function activeTradeIdsOfMember(
  tx: Tx,
  orgId: string,
  membershipId: string,
): Promise<string[]> {
  const rows = await tx.tradeRequest.findMany({
    where: activeTradesOfMemberWhere(orgId, membershipId),
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  return rows.map((r) => r.id);
}

/**
 * After the shift locks: true when every active trade of the shifts is one the caller locked
 * with `lockActiveTradesOf`. New trades are only proposed under the shift lock, so once the
 * caller holds the shifts the set cannot grow; false means one was proposed in between and the
 * caller retries.
 */
export async function activeTradesUnchanged(
  tx: Tx,
  orgId: string,
  shiftIds: string[],
  lockedIds: readonly string[],
): Promise<boolean> {
  const current = await activeTradeIdsOf(tx, orgId, shiftIds);
  return current.every((id) => lockedIds.includes(id));
}

/** Locks one trade and returns its fresh row; a missing or foreign-org id is NOT_FOUND. */
export async function lockTrade(tx: Tx, orgId: string, tradeId: string): Promise<TradeRequest> {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "trade_requests"
     WHERE id = ${tradeId} AND organization_id = ${orgId} FOR UPDATE`;
  const [row] = await loadLocked(
    tx,
    locked.map((r) => r.id),
  );
  if (!row) throw new DomainError('NOT_FOUND', 'Not found');
  return row;
}

/**
 * Locks the active trades that touch any of the given shifts (either side), ONE statement,
 * ascending id. Take it before the invite/offer/shift locks; the caller re-reads after the later
 * locks and retries when the set changed.
 */
export async function lockActiveTradesOf(
  tx: Tx,
  orgId: string,
  shiftIds: string[],
): Promise<TradeRequest[]> {
  const ids = [...new Set(shiftIds)];
  if (ids.length === 0) return [];
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "trade_requests"
     WHERE organization_id = ${orgId}
       AND status = ANY(${ACTIVE_STATUSES}::"TradeStatus"[])
       AND (initiator_shift_id = ANY(${ids}::text[]) OR counterparty_shift_id = ANY(${ids}::text[]))
     ORDER BY id FOR UPDATE`;
  return loadLocked(
    tx,
    locked.map((r) => r.id),
  );
}

/** Locks the active trades where the member is initiator or counterparty, ascending id. */
export async function lockActiveTradesOfMember(
  tx: Tx,
  orgId: string,
  membershipId: string,
): Promise<TradeRequest[]> {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "trade_requests"
     WHERE organization_id = ${orgId}
       AND status = ANY(${ACTIVE_STATUSES}::"TradeStatus"[])
       AND (initiator_membership_id = ${membershipId} OR counterparty_membership_id = ${membershipId})
     ORDER BY id FOR UPDATE`;
  return loadLocked(
    tx,
    locked.map((r) => r.id),
  );
}

/**
 * Locks the given memberships in ONE statement, ascending id (last in the global order).
 * NO KEY UPDATE, like `lockMembership`: it still serialises writers but does not block the
 * FOR KEY SHARE that notification inserts take on recipient rows.
 */
export async function lockMemberships(
  tx: Tx,
  orgId: string,
  membershipIds: string[],
): Promise<string[]> {
  const ids = [...new Set(membershipIds)];
  if (ids.length === 0) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "memberships"
     WHERE organization_id = ${orgId} AND id = ANY(${ids}::text[])
     ORDER BY id FOR NO KEY UPDATE`;
  return rows.map((r) => r.id);
}
