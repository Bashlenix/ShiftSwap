import type { NotificationNames, NotificationPayload } from '@shiftswap/shared';
import type { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

type Db = Prisma.TransactionClient | PrismaService;

const FIELDS = [
  ['actor', 'actorMembershipId'],
  ['owner', 'ownerMembershipId'],
  ['selected', 'selectedMembershipId'],
  ['subject', 'subjectMembershipId'],
  ['initiator', 'initiatorMembershipId'],
  ['counterparty', 'counterpartyMembershipId'],
] as const;

/**
 * membershipId -> current displayName for every person ID in `payloads`: ONE query, scoped to
 * `orgId`, so an ID from another org never resolves.
 */
export async function resolveNames(
  db: Db,
  orgId: string,
  payloads: readonly NotificationPayload[],
): Promise<Map<string, string>> {
  const ids = new Set<string>();
  for (const p of payloads) {
    for (const [, field] of FIELDS) {
      const id = p?.[field];
      if (typeof id === 'string') ids.add(id);
    }
  }
  if (ids.size === 0) return new Map();
  const rows = await db.membership.findMany({
    where: { organizationId: orgId, id: { in: [...ids] } },
    select: { id: true, displayName: true },
  });
  return new Map(rows.map((r) => [r.id, r.displayName]));
}

/** The `names` of one payload; a role is omitted when its ID is missing or unknown. */
export function namesFor(
  payload: NotificationPayload,
  resolved: ReadonlyMap<string, string>,
): NotificationNames {
  const out: NotificationNames = {};
  for (const [key, field] of FIELDS) {
    const id = payload?.[field];
    const name = typeof id === 'string' ? resolved.get(id) : undefined;
    if (name !== undefined) out[key] = name;
  }
  return out;
}
