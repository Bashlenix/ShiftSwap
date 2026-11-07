import type { Prisma } from '../generated/prisma/client';
import { DomainError } from './domain-error';

/**
 * The sole-manager rule (SDD §17): a manager may approve a change to their own schedule only
 * when the org has exactly one ACTIVE MANAGER/ADMIN, i.e. nobody else could approve it.
 * Call it only when the approver is involved; otherwise there is nothing to check.
 */
export async function assertSelfApprovalAllowed(
  tx: Prisma.TransactionClient,
  orgId: string,
  message: string,
): Promise<void> {
  const approvers = await tx.membership.count({
    where: { organizationId: orgId, status: 'ACTIVE', accessLevel: { in: ['MANAGER', 'ADMIN'] } },
  });
  if (approvers !== 1) throw new DomainError('SELF_APPROVAL_FORBIDDEN', message);
}
