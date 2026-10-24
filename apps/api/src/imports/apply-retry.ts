/** Retry checks shared by the CSV appliers: each one is safe to retry from the start. */

/** Two imports created the same new external_id at once: the loser retries and updates. */
export function isExternalIdRace(e: unknown): boolean {
  const err = e as { code?: unknown; meta?: unknown; message?: unknown } | null;
  if (err?.code !== 'P2002') return false;
  const text = JSON.stringify(err.meta ?? null) + String(err.message ?? '');
  return text.includes('external_id') || text.includes('externalId');
}

/** Deadlock (40P01) or serialization failure (40001 / Prisma P2034): safe to retry. */
export function isTxConflict(e: unknown): boolean {
  const err = e as { code?: unknown; meta?: unknown; message?: unknown } | null;
  if (!err) return false;
  if (err.code === 'P2034' || err.code === '40P01' || err.code === '40001') return true;
  const text = JSON.stringify(err.meta ?? null) + String(err.message ?? '');
  return /40P01|40001|deadlock detected|could not serialize/i.test(text);
}
