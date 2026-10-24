import { DomainError } from '../common/domain-error';
import type { Prisma } from '../generated/prisma/client';

/**
 * Validates and share-locks referenced skills (org-scoped, ascending id) BEFORE any join-row
 * write. FOR KEY SHARE conflicts with a skill delete's FOR UPDATE, so a concurrent delete either
 * finishes first (the skill is gone -> 404) or waits and then sees the new join row
 * (SKILL_IN_USE). Lock order: offer -> shift -> membership -> skill.
 */
export async function lockSkills(
  tx: Prisma.TransactionClient,
  orgId: string,
  skillIds: string[],
): Promise<void> {
  const unique = [...new Set(skillIds)];
  if (unique.length === 0) return;
  const found = await shareLockSkills(tx, orgId, unique);
  if (found.length !== unique.length) throw new DomainError('NOT_FOUND', 'Not found');
}

/**
 * The same FOR KEY SHARE lock without the existence check: returns the ids that still exist.
 * For callers that re-validate after locking and report a missing skill themselves.
 */
export async function shareLockSkills(
  tx: Prisma.TransactionClient,
  orgId: string,
  skillIds: string[],
): Promise<string[]> {
  const unique = [...new Set(skillIds)];
  if (unique.length === 0) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "skills"
     WHERE organization_id = ${orgId} AND id = ANY(${unique}::text[])
     ORDER BY id FOR KEY SHARE`;
  return rows.map((r) => r.id);
}
