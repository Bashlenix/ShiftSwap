import { Injectable } from '@nestjs/common';
import {
  shiftTimesError,
  type CreateShiftInput,
  type RuleCode,
  type ShiftDto,
  type ShiftWriteResponse,
  type UpdateShiftInput,
} from '@shiftswap/shared';
import { AuditService } from '../audit/audit.service';
import { sameSet } from '../common/same-set';
import { DomainError } from '../common/domain-error';
import type { Prisma } from '../generated/prisma/client';
import { checkEligibility } from '../matching/eligibility';
import { EligibilityLoader } from '../matching/eligibility-loader';
import { OfferLifecycle } from '../offers/offer-lifecycle';
import { lockMembership, lockShift } from '../offers/offer-locks';
import { PrismaService } from '../prisma/prisma.service';
import { lockSkills } from '../skills/skill-locks';
import { TradeLifecycle } from '../trades/trade-lifecycle';
import { activeTradesUnchanged, lockActiveTradesOf } from '../trades/trade-locks';
import type { OrgContext } from '../tenancy/org-context.decorator';
import {
  SHIFT_INCLUDE,
  toAuditSnapshot,
  toShiftDto,
  type AuditableShift,
  type ShiftRow,
} from './shift-mapper';
import type { ShiftChange } from './shift-change';

type Tx = Prisma.TransactionClient;

/** Values of a new shift; the caller has resolved and validated them. */
export interface NewShift {
  startAt: Date;
  endAt: Date;
  /** Unique. */
  skillIds: string[];
  assignedMembershipId: string | null;
  location: string | null;
  notes: string | null;
}

/** A shift edit: times always, any other field only when defined. */
export interface ShiftPatch {
  startAt: Date;
  endAt: Date;
  skillIds?: string[];
  assignedMembershipId?: string | null;
  location?: string | null;
  notes?: string | null;
}

/** Marks a write as coming from a CSV import (SDD §22). */
export interface ShiftImportMarks {
  source: 'CSV';
  /** Stored on create only; null for a row without one. */
  externalId?: string | null;
}

const notFound = () => new DomainError('NOT_FOUND', 'Not found');
const RETRY = Symbol('retry');
const MAX_LOCK_ATTEMPTS = 3;

@Injectable()
export class ShiftsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly loader: EligibilityLoader,
    private readonly lifecycle: OfferLifecycle,
    private readonly tradeLifecycle: TradeLifecycle,
  ) {}

  async list(org: OrgContext, from: Date, to: Date, mine: boolean): Promise<ShiftDto[]> {
    const rows = await this.prisma.shift.findMany({
      where: {
        organizationId: org.orgId,
        deletedAt: null,
        startAt: { lt: to },
        endAt: { gt: from },
        ...(mine ? { assignedMembershipId: org.membershipId } : {}),
      },
      include: SHIFT_INCLUDE,
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => toShiftDto(r, org));
  }

  /** 404 when the shift is soft-deleted or belongs to another org. */
  async findInOrg(orgId: string, shiftId: string, db: Tx | PrismaService = this.prisma) {
    const row = await db.shift.findFirst({
      where: { id: shiftId, organizationId: orgId, deletedAt: null },
      include: SHIFT_INCLUDE,
    });
    if (!row) throw notFound();
    return row;
  }

  /**
   * Marks or unmarks the caller's own shift as open to exchange. Writes only the marker column:
   * no version bump (it would invalidate active trades and managers' optimistic locks). The
   * statement is audited as `shift.exchange_interest_set` (ids and the boolean only), in the same
   * transaction, and only when the effective value changes, so a repeated call writes nothing new.
   */
  async setExchangeInterest(org: OrgContext, shiftId: string, open: boolean): Promise<ShiftDto> {
    return this.prisma.$transaction(async (tx) => {
      await lockShift(tx, org.orgId, shiftId);
      const current = await this.findInOrg(org.orgId, shiftId, tx);
      if (current.assignedMembershipId !== org.membershipId) {
        throw new DomainError('FORBIDDEN', 'You can only change this for your own shift');
      }
      const target = open ? org.membershipId : null;
      if (current.exchangeOpenByMembershipId !== target) {
        await tx.shift.updateMany({
          where: {
            id: shiftId,
            organizationId: org.orgId,
            deletedAt: null,
            assignedMembershipId: org.membershipId,
          },
          data: { exchangeOpenByMembershipId: target },
        });
      }
      // A stale marker from a former assignee counts as closed (see isOpenToExchange).
      const wasOpen = current.exchangeOpenByMembershipId === org.membershipId;
      if (wasOpen !== open) {
        await this.audit.record(tx, {
          orgId: org.orgId,
          actorMembershipId: org.membershipId,
          action: 'shift.exchange_interest_set',
          entityType: 'shift',
          entityId: shiftId,
          before: { openToExchange: wasOpen },
          after: { openToExchange: open },
        });
      }
      return toShiftDto(await this.findInOrg(org.orgId, shiftId, tx), org);
    });
  }

  async create(org: OrgContext, input: CreateShiftInput): Promise<ShiftWriteResponse> {
    const skillIds = [...new Set(input.requiredSkillIds)];
    return this.prisma.$transaction(async (tx) => {
      if (input.assignedMembershipId) {
        await this.lockActiveAssignee(tx, org.orgId, input.assignedMembershipId);
      }
      await lockSkills(tx, org.orgId, skillIds);
      const created = await this.createInTx(tx, org, {
        startAt: new Date(input.startAt),
        endAt: new Date(input.endAt),
        skillIds,
        assignedMembershipId: input.assignedMembershipId,
        location: input.location ?? null,
        notes: input.notes ?? null,
      });
      return {
        shift: toShiftDto(created, org),
        warnings: await this.warningsFor(tx, org, created),
      };
    });
  }

  /**
   * Inserts a shift and audits `shift.created`. The caller holds the locks (active assignee
   * membership, then the skills) and has validated the values. `marks` tags an import.
   */
  async createInTx(
    tx: Tx,
    org: OrgContext,
    data: NewShift,
    marks?: ShiftImportMarks,
  ): Promise<ShiftRow> {
    const created = await tx.shift.create({
      data: {
        organizationId: org.orgId,
        startAt: data.startAt,
        endAt: data.endAt,
        assignedMembershipId: data.assignedMembershipId,
        location: data.location,
        notes: data.notes,
        ...(marks ? { source: marks.source, externalId: marks.externalId } : {}),
        skills: { create: data.skillIds.map((skillId) => ({ skillId })) },
      },
      include: SHIFT_INCLUDE,
    });
    await this.audit.record(tx, {
      orgId: org.orgId,
      actorMembershipId: org.membershipId,
      action: 'shift.created',
      entityType: 'shift',
      entityId: created.id,
      after: toAuditSnapshot(created),
      ...(marks ? { metadata: { source: marks.source } } : {}),
    });
    return created;
  }

  async update(
    org: OrgContext,
    shiftId: string,
    input: UpdateShiftInput,
  ): Promise<ShiftWriteResponse> {
    return this.inShiftWriteTx(org.orgId, shiftId, async (tx) => {
      const before = await this.findInOrg(org.orgId, shiftId, tx);

      const startAt = input.startAt ?? before.startAt.toISOString();
      const endAt = input.endAt ?? before.endAt.toISOString();
      const message = shiftTimesError(startAt, endAt);
      if (message) {
        throw new DomainError('VALIDATION_FAILED', 'Request validation failed', {
          issues: [{ path: 'endAt', message }],
        });
      }

      const skillIds = input.requiredSkillIds ? [...new Set(input.requiredSkillIds)] : undefined;
      // A new assignee, or any assignee of a shift that (now) starts in the future, must be
      // active; edits of a past or in-progress shift keep its (possibly deactivated) holder.
      const assignee =
        input.assignedMembershipId !== undefined
          ? input.assignedMembershipId
          : before.assignedMembershipId;
      if (
        assignee &&
        (assignee !== before.assignedMembershipId || new Date(startAt) > new Date())
      ) {
        await this.lockActiveAssignee(tx, org.orgId, assignee);
      } else if (input.assignedMembershipId) {
        await this.assertMemberInOrg(tx, org.orgId, input.assignedMembershipId);
      }
      const timesChanged =
        new Date(startAt).getTime() !== before.startAt.getTime() ||
        new Date(endAt).getTime() !== before.endAt.getTime();
      if (skillIds) await lockSkills(tx, org.orgId, skillIds);
      // Moving the shift (e.g. from the past into the future) changes whether a skill delete
      // counts it as "in use", so its current skills are locked too, at the same position.
      else if (timesChanged) {
        await lockSkills(
          tx,
          org.orgId,
          before.skills.map((s) => s.skillId),
        );
      }

      await this.updateInTx(
        tx,
        org,
        shiftId,
        before,
        {
          startAt: new Date(startAt),
          endAt: new Date(endAt),
          skillIds,
          assignedMembershipId: input.assignedMembershipId,
          location: input.location,
          notes: input.notes,
        },
        { version: input.version },
      );
      const after = await this.findInOrg(org.orgId, shiftId, tx);
      return { shift: toShiftDto(after, org), warnings: await this.warningsFor(tx, org, after) };
    });
  }

  /**
   * Writes a shift edit and its offer and trade side effects (`OfferLifecycle.onShiftChanged`,
   * `TradeLifecycle.onShiftChanged`), then audits `shift.updated`. The caller holds the locks in
   * the order trade_requests -> offer -> shift -> membership -> skills and has validated the values. An undefined field stays as it is. With
   * `opts.version` the write is optimistic (409 on a miss); an import passes none, because it
   * re-read the shift under its lock. `opts.marks` tags an import in the audit. Returns nothing:
   * a caller that needs the row re-reads it.
   */
  async updateInTx(
    tx: Tx,
    org: OrgContext,
    shiftId: string,
    before: AuditableShift,
    patch: ShiftPatch,
    opts: { version?: number; marks?: ShiftImportMarks } = {},
  ): Promise<void> {
    const { count } = await tx.shift.updateMany({
      where: {
        id: shiftId,
        organizationId: org.orgId,
        deletedAt: null,
        ...(opts.version !== undefined ? { version: opts.version } : {}),
      },
      data: {
        startAt: patch.startAt,
        endAt: patch.endAt,
        ...(patch.assignedMembershipId !== undefined
          ? { assignedMembershipId: patch.assignedMembershipId }
          : {}),
        ...(patch.location !== undefined ? { location: patch.location } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        version: { increment: 1 },
      },
    });
    if (count === 0) await this.failWrite(tx, org.orgId, shiftId);

    const { skillIds } = patch;
    if (skillIds) {
      await tx.shiftSkill.deleteMany({ where: { shiftId } });
      await tx.shiftSkill.createMany({ data: skillIds.map((skillId) => ({ shiftId, skillId })) });
    }
    const change: ShiftChange = {
      timesOrSkillsChanged:
        patch.startAt.getTime() !== before.startAt.getTime() ||
        patch.endAt.getTime() !== before.endAt.getTime() ||
        (skillIds !== undefined &&
          !sameSet(
            skillIds,
            before.skills.map((s) => s.skillId),
          )),
      assigneeChanged:
        patch.assignedMembershipId !== undefined &&
        patch.assignedMembershipId !== before.assignedMembershipId,
      newStartAt: patch.startAt,
    };
    const marks = opts.marks ? { source: opts.marks.source } : {};
    await this.lifecycle.onShiftChanged(tx, org.orgId, shiftId, change, org.membershipId, marks);
    // Same change, same actor: a material edit invalidates the shift's active trades (the caller
    // locked them first); a cosmetic one moves their stored shift version along.
    await this.tradeLifecycle.onShiftChanged(
      tx,
      org.orgId,
      shiftId,
      change,
      org.membershipId,
      marks,
    );
    // The stored state, built without a re-read: the shift is locked, and the lifecycles only
    // touch the shift's offer, its acceptances and its trades, never the shift row.
    const after: AuditableShift = {
      startAt: patch.startAt,
      endAt: patch.endAt,
      assignedMembershipId:
        patch.assignedMembershipId !== undefined
          ? patch.assignedMembershipId
          : before.assignedMembershipId,
      skills: skillIds ? skillIds.map((skillId) => ({ skillId })) : before.skills,
    };
    await this.audit.record(tx, {
      orgId: org.orgId,
      actorMembershipId: org.membershipId,
      action: 'shift.updated',
      entityType: 'shift',
      entityId: shiftId,
      before: toAuditSnapshot(before),
      after: toAuditSnapshot(after),
      ...(opts.marks ? { metadata: { source: opts.marks.source } } : {}),
    });
  }

  async remove(org: OrgContext, shiftId: string, version: number): Promise<void> {
    await this.inShiftWriteTx(org.orgId, shiftId, async (tx) => {
      const before = await this.findInOrg(org.orgId, shiftId, tx);
      const { count } = await tx.shift.updateMany({
        where: { id: shiftId, organizationId: org.orgId, version, deletedAt: null },
        data: { deletedAt: new Date(), version: { increment: 1 } },
      });
      if (count === 0) await this.failWrite(tx, org.orgId, shiftId);
      await this.audit.record(tx, {
        orgId: org.orgId,
        actorMembershipId: org.membershipId,
        action: 'shift.deleted',
        entityType: 'shift',
        entityId: shiftId,
        before: toAuditSnapshot(before),
      });
      await this.lifecycle.onShiftDeleted(tx, org.orgId, shiftId, org.membershipId);
      await this.tradeLifecycle.onShiftDeleted(tx, org.orgId, shiftId, org.membershipId);
    });
  }

  /**
   * Shift write transaction with the lock order trade_requests -> offer -> shift (SDD §25): lock
   * the shift's active trades, then its OPEN offer, then the shift row. If a trade or an offer was
   * created between the plain read and the shift lock, nothing has been written yet, so the
   * transaction is simply retried.
   */
  private async inShiftWriteTx<T>(
    orgId: string,
    shiftId: string,
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const result = await this.prisma.$transaction(async (tx) => {
        const lockedTradeIds = (await lockActiveTradesOf(tx, orgId, [shiftId])).map((t) => t.id);
        const lockedOfferId = await this.lifecycle.lockOpenOfferOf(tx, orgId, shiftId);
        await lockShift(tx, orgId, shiftId);
        if (
          !(await activeTradesUnchanged(tx, orgId, [shiftId], lockedTradeIds)) ||
          !(await this.lifecycle.openOfferUnchanged(tx, orgId, shiftId, lockedOfferId))
        ) {
          return RETRY;
        }
        return { value: await fn(tx) };
      });
      if (result !== RETRY) return result.value;
      if (attempt >= MAX_LOCK_ATTEMPTS) {
        throw new DomainError('VERSION_CONFLICT', 'The shift was changed by someone else');
      }
    }
  }

  /** Version check missed: gone -> 404, otherwise somebody else changed it -> 409. */
  private async failWrite(tx: Tx, orgId: string, shiftId: string): Promise<never> {
    const current = await tx.shift.findFirst({
      where: { id: shiftId, organizationId: orgId, deletedAt: null },
      select: { version: true },
    });
    if (!current) throw notFound();
    throw new DomainError('VERSION_CONFLICT', 'The shift was changed by someone else', {
      currentVersion: current.version,
    });
  }

  private async assertMemberInOrg(tx: Tx, orgId: string, membershipId: string): Promise<void> {
    const m = await tx.membership.count({ where: { organizationId: orgId, id: membershipId } });
    if (m === 0) throw notFound();
  }

  /**
   * Locks the assignee's membership (after any offer -> shift locks, keeping the SDD §25 order)
   * so a concurrent deactivation cannot slip in between; foreign/unknown -> 404,
   * DEACTIVATED -> 409 INVALID_TRANSITION.
   */
  private async lockActiveAssignee(tx: Tx, orgId: string, membershipId: string): Promise<void> {
    await lockMembership(tx, orgId, membershipId);
    const m = await tx.membership.findUniqueOrThrow({
      where: { id: membershipId },
      select: { status: true },
    });
    if (m.status !== 'ACTIVE') {
      throw new DomainError('INVALID_TRANSITION', 'This person is deactivated.');
    }
  }

  /** Non-blocking assignment warnings (IS_OWNER is expected here, so it is dropped). */
  private async warningsFor(tx: Tx, org: OrgContext, shift: ShiftRow): Promise<RuleCode[]> {
    if (!shift.assignedMembershipId) return [];
    const target = EligibilityLoader.toTargetShift(shift);
    const loaded = await this.loader.load(tx, org, target, [shift.assignedMembershipId]);
    const entry = loaded.get(shift.assignedMembershipId);
    if (!entry) return [];
    return checkEligibility(entry.ctx, target).failedRules.filter((r) => r !== 'IS_OWNER');
  }
}
