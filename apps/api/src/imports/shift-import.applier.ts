import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ImportResultDto } from '@shiftswap/shared';
import { DomainError } from '../common/domain-error';
import { sameSet } from '../common/same-set';
import { lockMembersAndAdmins } from '../members/admin-locks';
import { lockOpenOffersOf, lockShifts } from '../offers/offer-locks';
import { PrismaService } from '../prisma/prisma.service';
import { ShiftsService } from '../shifts/shifts.service';
import { shareLockSkills } from '../skills/skill-locks';
import type { OrgContext } from '../tenancy/org-context.decorator';
import { activeTradesUnchanged, lockActiveTradesOf } from '../trades/trade-locks';
import {
  busyError,
  IMPORT_TX_TIMEOUT_MS,
  isExternalIdRace,
  isTxConflict,
  isTxStartTimeout,
  isTxTimeout,
  retryBackoffMs,
  sleep,
  tooLargeToApply,
} from './apply-retry';
import type { CsvRow } from './csv-reader';
import type { Db } from './member-import.planner';
import { ShiftImportPlanner, type ShiftOp, type ShiftPlan } from './shift-import.planner';

const MAX_ATTEMPTS = 3;
const CSV = { source: 'CSV' } as const;

/** What a plan needs locked before it may be written. */
interface LockSet {
  /** Shifts the plan updates (their OPEN offers are locked first). */
  shiftIds: string[];
  /** Assignees of created and updated shifts. */
  membershipIds: string[];
  skillIds: string[];
}

/**
 * Thrown inside the transaction when the data moved between the unlocked read and the locks: the
 * re-plan needs a lock that was not taken, or the active trades or OPEN offers of the locked
 * shifts changed.
 * Nothing is written yet, so the whole transaction is retried.
 */
class LocksChanged extends Error {}

/**
 * Applies a shift CSV (SDD §22) in ONE transaction: plan, lock in the global order (active
 * trades of the updated shifts -> their OPEN offers -> those shifts -> assignee memberships ->
 * skills), re-plan on the transaction client under those locks, then write through
 * `ShiftsService.createInTx` / `updateInTx`, the same path (and `OfferLifecycle` /
 * `TradeLifecycle.onShiftChanged`) as a manual edit. Any row
 * error writes nothing (422 IMPORT_INVALID). Imports skip the version check (the re-plan read
 * every updated shift under its lock) and return no eligibility warnings (SDD §22).
 */
@Injectable()
export class ShiftImportApplier {
  private readonly logger = new Logger(ShiftImportApplier.name);

  constructor(
    @Inject(IMPORT_TX_TIMEOUT_MS) private readonly timeoutMs: number,
    private readonly prisma: PrismaService,
    private readonly planner: ShiftImportPlanner,
    private readonly shifts: ShiftsService,
  ) {}

  async apply(org: OrgContext, rows: CsvRow[], listSeparator: ';' | '|'): Promise<ImportResultDto> {
    for (let attempt = 1; ; attempt++) {
      try {
        const plan = await this.prisma.$transaction(
          (tx) => this.applyInTx(tx, org, rows, listSeparator),
          { timeout: this.timeoutMs },
        );
        this.logger.log({ orgId: org.orgId, ...plan.counts }, 'shift import applied');
        return { dryRun: false, counts: plan.counts, errors: [], warnings: plan.warnings };
      } catch (e) {
        // Past the timeout the transaction rolled back; a retry would time out again.
        if (isTxTimeout(e)) throw tooLargeToApply();
        // Retry when the data moved under us; the rolled-back attempt wrote nothing.
        if (!(e instanceof LocksChanged) && !isExternalIdRace(e) && !isTxConflict(e)) throw e;
        if (attempt >= MAX_ATTEMPTS) {
          // No pooled connection for the transaction: the server is busy, nobody changed data.
          if (isTxStartTimeout(e)) throw busyError();
          throw new DomainError('VERSION_CONFLICT', 'Shifts were changed by someone else');
        }
        await sleep(retryBackoffMs(attempt));
      }
    }
  }

  private async applyInTx(
    tx: Db,
    org: OrgContext,
    rows: CsvRow[],
    listSeparator: ';' | '|',
  ): Promise<ShiftPlan> {
    const first = await this.planner.plan(tx, org, rows, listSeparator);
    const locked = await this.lock(tx, org.orgId, needs(first));
    const plan = await this.planner.plan(tx, org, rows, listSeparator);
    if (plan.errors.length > 0) {
      throw new DomainError('IMPORT_INVALID', 'The file cannot be imported', { rows: plan.errors });
    }
    if (!covers(locked, needs(plan))) throw new LocksChanged();

    for (const op of writeOrder(plan.ops)) {
      if (op.kind === 'create') {
        const { externalId, ...data } = op.data;
        await this.shifts.createInTx(tx, org, data, { ...CSV, externalId });
      } else if (op.kind === 'update') {
        const { data, before } = op;
        await this.shifts.updateInTx(
          tx,
          org,
          op.shiftId,
          { ...before, skills: before.skillIds.map((skillId) => ({ skillId })) },
          {
            startAt: data.startAt,
            endAt: data.endAt,
            skillIds: data.skillIds,
            assignedMembershipId: data.assignedMembershipId,
            location: data.location,
            notes: data.notes,
          },
          { marks: CSV },
        );
      }
    }
    return plan;
  }

  /** Global lock order; never inverted. Returns what was actually locked. */
  private async lock(tx: Db, orgId: string, want: LockSet): Promise<LockSet> {
    const tradeIds = (await lockActiveTradesOf(tx, orgId, want.shiftIds)).map((t) => t.id);
    const offerIds = await this.lockOpenOffers(tx, orgId, want.shiftIds);
    const shiftIds = await lockShifts(tx, orgId, want.shiftIds);
    // A trade or offer created between its lock and the shift lock is not held: retry, as
    // `ShiftsService.inShiftWriteTx` does. Once the shifts are locked, neither can appear.
    if (!(await activeTradesUnchanged(tx, orgId, want.shiftIds, tradeIds))) {
      throw new LocksChanged();
    }
    const open = await tx.offer.findMany({
      where: { organizationId: orgId, shiftId: { in: want.shiftIds }, status: 'OPEN' },
      select: { id: true },
    });
    const openIds = open.map((o) => o.id);
    if (!sameSet(offerIds, openIds)) throw new LocksChanged();
    const membershipIds = await lockMembersAndAdmins(tx, orgId, want.membershipIds, false);
    // A skill deleted meanwhile is simply not locked; the re-plan reports UNKNOWN_SKILL.
    const skillIds = await shareLockSkills(tx, orgId, want.skillIds);
    return { shiftIds, membershipIds, skillIds };
  }

  /** Step 1 of the lock order (own method so a test can act between it and the shift locks). */
  private lockOpenOffers(tx: Db, orgId: string, shiftIds: string[]): Promise<string[]> {
    return lockOpenOffersOf(tx, orgId, shiftIds);
  }
}

/**
 * Creates sorted by external_id (rows without one last, in file order), then updates in file
 * order. Two imports creating the same new ids then insert them in the same order, so they
 * queue on the unique index instead of deadlocking. Updates are already row-locked.
 */
function writeOrder(ops: ShiftOp[]): ShiftOp[] {
  const key = (o: ShiftOp) => (o.kind === 'create' ? o.data.externalId : null);
  const keyed = ops.filter((o) => key(o) !== null);
  keyed.sort((a, b) => (key(a)! < key(b)! ? -1 : key(a)! > key(b)! ? 1 : 0));
  const unkeyed = ops.filter((o) => o.kind === 'create' && key(o) === null);
  return [...keyed, ...unkeyed, ...ops.filter((o) => o.kind === 'update')];
}

/** The locks a plan's writes need. */
function needs(plan: ShiftPlan): LockSet {
  const writes = plan.ops.filter((o) => o.kind !== 'unchanged');
  return {
    shiftIds: [...new Set(writes.flatMap((o) => (o.kind === 'update' ? [o.shiftId] : [])))],
    membershipIds: [
      ...new Set(
        writes.flatMap((o) => (o.data.assignedMembershipId ? [o.data.assignedMembershipId] : [])),
      ),
    ],
    skillIds: [...new Set(writes.flatMap((o) => o.data.skillIds))],
  };
}

function covers(locked: LockSet, want: LockSet): boolean {
  const has = (held: string[], need: string[]) => {
    const set = new Set(held);
    return need.every((x) => set.has(x));
  };
  return (
    has(locked.shiftIds, want.shiftIds) &&
    has(locked.membershipIds, want.membershipIds) &&
    has(locked.skillIds, want.skillIds)
  );
}
