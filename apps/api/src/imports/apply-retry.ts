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
export function isTxStartTimeout(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null;
  return err?.code === 'P2028' && /unable to start a transaction/i.test(String(err?.message ?? ''));
}

/** Pause before retry number `attempt` (1-based): 50 ms times the attempt. */
export const retryBackoffMs = (attempt: number): number => 50 * attempt;

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 503 for a file whose transaction never got a pooled connection (nothing ran). */
export function busyError(): DomainError {
  return new DomainError('SERVICE_UNAVAILABLE', 'The server is busy. Please try again.');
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

/** Injection token: transaction timeout (ms) of the CSV appliers. Tests override it. */
export const IMPORT_TX_TIMEOUT_MS = Symbol('IMPORT_TX_TIMEOUT_MS');
export const DEFAULT_IMPORT_TX_TIMEOUT_MS = 60_000;

/**
 * Value of the test-only env var `IMPORT_TX_TIMEOUT_MS`: an integer of 100 to 600_000 ms, else
 * the 60 s default.
 */
export function txTimeoutMs(env: NodeJS.ProcessEnv): number {
  const raw = env.IMPORT_TX_TIMEOUT_MS;
  const ms = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return Number.isInteger(ms) && ms >= 100 && ms <= 600_000 ? ms : DEFAULT_IMPORT_TX_TIMEOUT_MS;
}
