import { Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';
import { PrismaService } from '../prisma/prisma.service';

export interface RetentionCounts {
  shifts: number;
  trades: number;
  offers: number;
  acceptances: number;
  auditLogs: number;
  notifications: number;
  unavailabilities: number;
}

/** Thrown after all categories ran when at least one failed; `counts` holds what was purged. */
export class RetentionError extends AggregateError {
  constructor(
    errors: unknown[],
    readonly counts: RetentionCounts,
  ) {
    super(errors, 'retention purge failed');
    this.name = 'RetentionError';
  }
}

const SHIFT_BATCH = 500;
const AUDIT_BATCH = 5000;

/**
 * Nightly retention purge (SDD §27). Deletes only old, terminal data, so it takes no workflow
 * locks. Cutoffs are strict `<`, computed in UTC.
 *
 * This is the ONLY code allowed to delete audit rows (SDD §26).
 */
@Injectable()
export class RetentionService {
  constructor(private readonly prisma: PrismaService) {}

  async purge(now: Date): Promise<RetentionCounts> {
    const utc = DateTime.fromJSDate(now, { zone: 'utc' });
    const shiftCutoff = utc.minus({ months: 24 }).toJSDate();
    const notificationCutoff = utc.minus({ days: 90 }).toJSDate();
    const unavailabilityCutoff = utc.minus({ days: 30 }).toJSDate();

    const counts: RetentionCounts = {
      shifts: 0,
      trades: 0,
      offers: 0,
      acceptances: 0,
      auditLogs: 0,
      notifications: 0,
      unavailabilities: 0,
    };

    // Each category runs on its own: one failing category must not block the others, or a
    // persistent failure would repeat every night. Failures are rethrown together at the end.
    const failures: unknown[] = [];
    const run = async (category: () => Promise<void>) => {
      try {
        await category();
      } catch (err) {
        failures.push(err);
      }
    };

    // Shifts (soft-deleted or not) by end_at; trades → acceptances → offers → shifts per batch.
    // A trade request referencing a purged shift on either side goes with it, whatever its
    // status (its FKs are RESTRICT, so it would block the shift delete forever).
    await run(async () => {
      for (;;) {
        const batch = await this.prisma.shift.findMany({
          where: { endAt: { lt: shiftCutoff } },
          select: { id: true },
          orderBy: { id: 'asc' },
          take: SHIFT_BATCH,
        });
        if (batch.length === 0) break;
        const ids = batch.map((s) => s.id);
        // Counted only once the transaction has committed.
        const deleted = await this.prisma.$transaction(async (tx) => ({
          trades: (
            await tx.tradeRequest.deleteMany({
              where: {
                OR: [{ initiatorShiftId: { in: ids } }, { counterpartyShiftId: { in: ids } }],
              },
            })
          ).count,
          acceptances: (
            await tx.acceptance.deleteMany({ where: { offer: { shiftId: { in: ids } } } })
          ).count,
          offers: (await tx.offer.deleteMany({ where: { shiftId: { in: ids } } })).count,
          shifts: (await tx.shift.deleteMany({ where: { id: { in: ids } } })).count,
        }));
        counts.trades += deleted.trades;
        counts.acceptances += deleted.acceptances;
        counts.offers += deleted.offers;
        counts.shifts += deleted.shifts;
        if (batch.length < SHIFT_BATCH) break;
      }
    });

    // Audit rows by created_at, in id batches.
    await run(async () => {
      for (;;) {
        const batch = await this.prisma.auditLog.findMany({
          where: { createdAt: { lt: shiftCutoff } },
          select: { id: true },
          orderBy: { id: 'asc' },
          take: AUDIT_BATCH,
        });
        if (batch.length === 0) break;
        counts.auditLogs += (
          await this.prisma.auditLog.deleteMany({ where: { id: { in: batch.map((a) => a.id) } } })
        ).count;
        if (batch.length < AUDIT_BATCH) break;
      }
    });

    // By created_at, regardless of email_dispatched_at.
    await run(async () => {
      counts.notifications = (
        await this.prisma.notification.deleteMany({
          where: { createdAt: { lt: notificationCutoff } },
        })
      ).count;
    });
    await run(async () => {
      counts.unavailabilities = (
        await this.prisma.unavailability.deleteMany({
          where: { endAt: { lt: unavailabilityCutoff } },
        })
      ).count;
    });

    if (failures.length > 0) {
      throw new RetentionError(failures, counts);
    }

    return counts;
  }
}
