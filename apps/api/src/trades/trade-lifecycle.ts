import { Injectable } from '@nestjs/common';
import type { TradeResolutionReason } from '@shiftswap/shared';
import { AuditService } from '../audit/audit.service';
import type { Prisma, TradeRequest } from '../generated/prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import type { ShiftChange } from '../shifts/shift-change';
import { activeTradesOfShiftsWhere, activeTradeWhere } from './trade-locks';
import { notifyTrade } from './trade-notifications';
import { assertTradeTransition } from './trade-state';
import { resolveTrade } from './trade-steps';

type Tx = Prisma.TransactionClient;
type LifecycleReason = Extract<
  TradeResolutionReason,
  'SHIFT_CHANGED' | 'SHIFT_DELETED' | 'MEMBER_DEACTIVATED'
>;

/**
 * Side effects of shift edits, shift deletes and member deactivation on direct trades. Every
 * method runs inside the caller's write transaction. Lock order: the caller FIRST calls
 * `lockActiveTradesOf` / `lockActiveTradesOfMember` from trade-locks (trade_requests come before
 * invites -> offers -> shifts -> memberships), then takes its other locks, then re-checks with
 * `activeTradesUnchanged` (or the member variant) and retries when the set grew.
 *
 * A trade that can no longer happen is INVALIDATED. It never creates, reopens or changes an
 * offer: both people keep the shifts they have (a failed trade is never a give-away).
 */
@Injectable()
export class TradeLifecycle {
  constructor(
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Runs after the shift write (its version is already + 1). A new assignee, new start/end or a
   * different required-skill set invalidates the shift's active trades (SHIFT_CHANGED).
   * Location, notes and other cosmetic edits keep them, and the stored shift version both people
   * consented to moves along with the edit, so approve does not mistake it for a material change.
   *
   * Version re-sync invariant: the caller holds the trade lock, and every material edit
   * invalidates the trade under that lock. So a stored version exactly one behind the new one
   * means the only change since consent is THIS cosmetic edit, and it is advanced. A stored
   * version further behind means something else changed the shift (e.g. a write that does not
   * pass through here); it is left stale on purpose, so approve sees the mismatch and invalidates.
   */
  async onShiftChanged(
    tx: Tx,
    orgId: string,
    shiftId: string,
    change: ShiftChange,
    actorMembershipId: string | null = null,
    opts: { source?: 'CSV' } = {},
  ): Promise<void> {
    if (change.assigneeChanged || change.timesOrSkillsChanged) {
      await this.invalidateTradesOf(
        tx,
        orgId,
        shiftId,
        'SHIFT_CHANGED',
        actorMembershipId,
        new Date(),
        opts,
      );
      return;
    }
    const { version } = await tx.shift.findFirstOrThrow({
      where: { id: shiftId, organizationId: orgId },
      select: { version: true },
    });
    const active = activeTradeWhere(orgId);
    await tx.tradeRequest.updateMany({
      where: { ...active, initiatorShiftId: shiftId, initiatorShiftVersion: version - 1 },
      data: { initiatorShiftVersion: version },
    });
    await tx.tradeRequest.updateMany({
      where: { ...active, counterpartyShiftId: shiftId, counterpartyShiftVersion: version - 1 },
      data: { counterpartyShiftVersion: version },
    });
  }

  /** A deleted shift invalidates its active trades (SHIFT_DELETED). */
  async onShiftDeleted(
    tx: Tx,
    orgId: string,
    shiftId: string,
    actorMembershipId: string | null = null,
  ): Promise<void> {
    await this.invalidateTradesOf(
      tx,
      orgId,
      shiftId,
      'SHIFT_DELETED',
      actorMembershipId,
      new Date(),
    );
  }

  /**
   * Deactivation: invalidates the trades the caller locked with `lockActiveTradesOfMember`
   * (MEMBER_DEACTIVATED), ascending id. Returns how many were invalidated.
   */
  async invalidateForMember(
    tx: Tx,
    orgId: string,
    trades: readonly TradeRequest[],
    actorMembershipId: string | null,
    now: Date,
  ): Promise<number> {
    const sorted = [...trades].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const t of sorted) {
      await this.invalidate(tx, orgId, t, 'MEMBER_DEACTIVATED', actorMembershipId, now);
    }
    return sorted.length;
  }

  private async invalidateTradesOf(
    tx: Tx,
    orgId: string,
    shiftId: string,
    reason: LifecycleReason,
    actorMembershipId: string | null,
    now: Date,
    mark: { source?: 'CSV' } = {},
  ): Promise<void> {
    // The caller locked these rows (lockActiveTradesOf) and checked the set under the shift lock.
    const trades = await tx.tradeRequest.findMany({
      where: activeTradesOfShiftsWhere(orgId, [shiftId]),
      orderBy: { id: 'asc' },
    });
    for (const t of trades) {
      await this.invalidate(tx, orgId, t, reason, actorMembershipId, now, mark);
    }
  }

  /**
   * Active -> INVALIDATED (resolvedBy = actor, null for the system), audited as
   * `trade.invalidated` with the reason. Both parties are told, the managers too if it was
   * PENDING; the actor is dropped.
   */
  private async invalidate(
    tx: Tx,
    orgId: string,
    trade: TradeRequest,
    reason: LifecycleReason,
    actorMembershipId: string | null,
    now: Date,
    mark: { source?: 'CSV' } = {},
  ): Promise<void> {
    assertTradeTransition(trade.status, 'INVALIDATED');
    const after = await resolveTrade(
      tx,
      this.audit,
      { orgId, membershipId: actorMembershipId },
      trade,
      { status: 'INVALIDATED', reason, audit: 'trade.invalidated' },
      now,
      { reason, ...mark },
    );
    const wasPending = trade.status === 'PENDING_MANAGER_APPROVAL';
    await notifyTrade(
      this.notifications,
      tx,
      orgId,
      'TRADE_INVALIDATED',
      after,
      {
        initiator: true,
        counterparty: true,
        managers: wasPending ? await this.notifications.managerIds(tx, orgId) : [],
      },
      actorMembershipId,
      { tradeReason: reason },
    );
  }
}
