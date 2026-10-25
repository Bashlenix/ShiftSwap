import type { ImportRowError } from '@shiftswap/shared';
import { DomainError } from '../common/domain-error';

/** Error checks shared by the CSV appliers. */

/** Two imports created the same new external_id at once: the loser retries and updates. */
export function isExternalIdRace(e: unknown): boolean {
  const err = e as { code?: unknown; meta?: unknown; message?: unknown } | null;
  if (err?.code !== 'P2002') return false;
  const text = JSON.stringify(err.meta ?? null) + String(err.message ?? '');
  return text.includes('external_id') || text.includes('externalId');
}

/** Prisma P2028 because no pooled connection was free to start the transaction. Nothing ran. */
function isTxStartTimeout(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null;
  return /unable to start a transaction/i.test(String(err?.message ?? ''));
}

/**
 * Deadlock (40P01), serialization failure (40001 / Prisma P2034) or a transaction that could not
 * get a connection in time (nothing ran): safe to retry.
 */
export function isTxConflict(e: unknown): boolean {
  const err = e as { code?: unknown; meta?: unknown; message?: unknown } | null;
  if (!err) return false;
  if (isTxStartTimeout(e)) return true;
  if (err.code === 'P2034' || err.code === '40P01' || err.code === '40001') return true;
  const text = JSON.stringify(err.meta ?? null) + String(err.message ?? '');
  return /40P01|40001|deadlock detected|could not serialize/i.test(text);
}

/**
 * The interactive transaction ran past its timeout (Prisma P2028: expired / already closed).
 * Not retried: it would again. Pool acquisition failures are not this; see isTxStartTimeout.
 */
export function isTxTimeout(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null;
  if (!err || isTxStartTimeout(e)) return false;
  if (err.code === 'P2028') return true;
  return /transaction.*(timeout|expired|already closed)/i.test(String(err.message ?? ''));
}

/** 422 for a file whose apply ran past the transaction timeout; nothing was written. */
export function tooLargeToApply(): DomainError {
  const row: ImportRowError = {
    row: 0,
    column: null,
    code: 'TOO_MANY_ROWS',
    message: 'This file is too large to import at once. Split it into smaller files.',
  };
  return new DomainError('IMPORT_INVALID', 'The file cannot be imported', { rows: [row] });
}
