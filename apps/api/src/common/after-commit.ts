import { Logger } from '@nestjs/common';
import type { Prisma, PrismaClient } from '../generated/prisma/client';

const logger = new Logger('AfterCommit');

/**
 * Runs `fn` in a transaction (with `options`, e.g. a longer timeout), then (only after a successful commit) the jobs queued
 * via `after`, sequentially. Job errors are logged and swallowed; a rolled-back
 * transaction runs no jobs.
 */
export async function withAfterCommit<T>(
  prisma: PrismaClient,
  fn: (tx: Prisma.TransactionClient, after: (job: () => Promise<void>) => void) => Promise<T>,
  options?: { timeout?: number },
): Promise<T> {
  const jobs: Array<() => Promise<void>> = [];
  const run = (tx: Prisma.TransactionClient) => fn(tx, (job) => void jobs.push(job));
  const result = await (options ? prisma.$transaction(run, options) : prisma.$transaction(run));
  for (const job of jobs) {
    try {
      await job();
    } catch (err) {
      logger.warn({ error: err instanceof Error ? err.name : 'unknown' });
    }
  }
  return result;
}
