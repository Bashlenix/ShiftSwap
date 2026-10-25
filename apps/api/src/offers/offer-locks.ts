import { DomainError } from '../common/domain-error';
import type { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

/*
 * Row locks for the swap workflow (SDD §25). Each lock is scoped by organization_id, so a
 * foreign-org id looks like a missing one (404). Callers MUST lock in the order
 * offer -> shift -> membership to avoid deadlocks. Only valid inside `prisma.$transaction`.
 */

const notFound = () => new DomainError('NOT_FOUND', 'Not found');

export async function lockOffer(tx: Tx, orgId: string, offerId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "offers" WHERE id = ${offerId} AND organization_id = ${orgId} FOR UPDATE`;
  if (rows.length === 0) throw notFound();
}

export async function lockShift(tx: Tx, orgId: string, shiftId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "shifts" WHERE id = ${shiftId} AND organization_id = ${orgId} FOR UPDATE`;
  if (rows.length === 0) throw notFound();
}

// NO KEY UPDATE still serialises lockMembership callers but does not conflict with the FOR KEY SHARE
// that notification inserts take on recipient rows (FK), which would otherwise risk deadlocks.
export async function lockMembership(tx: Tx, orgId: string, membershipId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "memberships" WHERE id = ${membershipId} AND organization_id = ${orgId} FOR NO KEY UPDATE`;
  if (rows.length === 0) throw notFound();
}

/**
 * Locks the OPEN offers of the given shifts in ONE statement, ascending offer id (the multi-shift
 * form of `OfferLifecycle.lockOpenOfferOf`). Returns the locked offer ids. Take it before
 * `lockShifts`; the caller re-reads the OPEN offers after the shift locks and retries when the
 * set changed.
 */
export async function lockOpenOffersOf(
  tx: Tx,
  orgId: string,
  shiftIds: string[],
): Promise<string[]> {
  const ids = [...new Set(shiftIds)];
  if (ids.length === 0) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "offers"
     WHERE organization_id = ${orgId} AND shift_id = ANY(${ids}::text[]) AND status = 'OPEN'
     ORDER BY id FOR UPDATE`;
  return rows.map((r) => r.id);
}

/** Locks the given shifts in ONE statement, ascending id. Returns the locked ids. */
export async function lockShifts(tx: Tx, orgId: string, shiftIds: string[]): Promise<string[]> {
  const ids = [...new Set(shiftIds)];
  if (ids.length === 0) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "shifts"
     WHERE organization_id = ${orgId} AND id = ANY(${ids}::text[])
     ORDER BY id FOR UPDATE`;
  return rows.map((r) => r.id);
}
