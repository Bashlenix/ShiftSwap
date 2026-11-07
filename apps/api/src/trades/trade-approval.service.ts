import { Injectable } from '@nestjs/common';
import type { RuleCode, TradeCheck, TradeDto, TradeResolutionReason } from '@shiftswap/shared';
import { AuditService } from '../audit/audit.service';
import { DomainError } from '../common/domain-error';
import { assertSelfApprovalAllowed } from '../common/self-approval';
import type { Prisma, TradeRequest } from '../generated/prisma/client';
import { EligibilityLoader } from '../matching/eligibility-loader';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { toAuditSnapshot } from '../shifts/shift-mapper';
import type { OrgContext } from '../tenancy/org-context.decorator';
import { lockTrade } from './trade-locks';
import { assertVersion, conflict, ineligible } from './trade-rules';
import { assertTradeTransition } from './trade-state';
import {
  expireOrFlagIfExpired,
  findTradeDto,
  lockTradeParties,
  notifyTradeAs,
  recheckTrade,
  resolveTrade,
  runExpiring,
  TRADE_IS_EXPIRED,
} from './trade-steps';
import type { ShiftWithSkills } from './trade-views';

type Tx = Prisma.TransactionClient;
type InvalidationReason = Extract<
  TradeResolutionReason,
  'SHIFT_CHANGED' | 'SHIFT_DELETED' | 'RECHECK_FAILED'
>;

/**
 * What the approve transaction decided. `changed` and `ineligible` have already COMMITTED the
 * trade as INVALIDATED; the error response is raised only after the commit, so the
 * invalidation is not rolled back with it (same pattern as OffersService.approve).
 */
type ApproveOutcome =
  | { kind: 'approved' }
  | { kind: 'expired' }
  | { kind: 'changed' }
  | { kind: 'ineligible'; check: TradeCheck };

/**
 * Manager decisions on a PENDING_MANAGER_APPROVAL trade: approve (the atomic swap) and reject.
 * Lock order, one statement per table, org-scoped, ascending id:
 * trade_requests -> offers -> shifts -> memberships.
 */
@Injectable()
export class TradeApprovalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly loader: EligibilityLoader,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Swaps both assignees in ONE transaction, or changes nothing. A changed shift or a failed
   * eligibility recheck turns the trade INVALIDATED (committed) and answers 409 / 422.
   * Repeating an approval you already made answers 200 with the trade.
   */
  async approve(org: OrgContext, tradeId: string, version: number): Promise<TradeDto> {
    const now = new Date();

    const outcome = await runExpiring(
      this.prisma,
      async (tx): Promise<ApproveOutcome | typeof TRADE_IS_EXPIRED> => {
        const trade = await lockTrade(tx, org.orgId, tradeId);
        if (await expireOrFlagIfExpired(tx, this.audit, this.notifications, trade, now)) {
          return TRADE_IS_EXPIRED;
        }
        if (trade.status === 'APPROVED' && trade.resolvedByMembershipId === org.membershipId) {
          return { kind: 'approved' }; // idempotent repeat
        }
        assertTradeTransition(trade.status, 'APPROVED');
        assertVersion(trade.version, version);
        const selfApproved =
          org.membershipId === trade.initiatorMembershipId ||
          org.membershipId === trade.counterpartyMembershipId;
        if (selfApproved) {
          await assertSelfApprovalAllowed(
            tx,
            org.orgId,
            'Another manager has to approve an exchange you are part of',
          );
        }

        const { match, openOffers } = await lockTradeParties(tx, org, trade);
        if (!match.ok) {
          await this.invalidate(tx, org, trade, match.reason, now);
          return { kind: 'changed' };
        }
        const parties = match.parties;
        if (openOffers > 0) throw conflict('One of these shifts is now offered');

        const check = await recheckTrade(this.loader, tx, org, parties);
        if (!check.ready) {
          await this.invalidate(tx, org, trade, 'RECHECK_FAILED', now, {
            initiator: check.initiator.failedRules,
            counterparty: check.counterparty.failedRules,
          });
          return { kind: 'ineligible', check };
        }

        // The swap. Each write is guarded by id, org, version and the expected assignee; anything
        // but exactly one row throws, which rolls back BOTH writes and everything after them.
        await this.reassign(
          tx,
          org,
          parties.initiatorShift,
          trade.initiatorMembershipId,
          trade.counterpartyMembershipId,
        );
        await this.reassign(
          tx,
          org,
          parties.counterpartyShift,
          trade.counterpartyMembershipId,
          trade.initiatorMembershipId,
        );
        const after = await resolveTrade(
          tx,
          this.audit,
          org,
          trade,
          { status: 'APPROVED', audit: 'trade.approved' },
          now,
          { selfApproved },
        );
        for (const [shift, to] of [
          [parties.initiatorShift, trade.counterpartyMembershipId],
          [parties.counterpartyShift, trade.initiatorMembershipId],
        ] as const) {
          const snapshot = { ...toAuditSnapshot(shift), version: shift.version };
          await this.audit.record(tx, {
            orgId: org.orgId,
            actorMembershipId: org.membershipId,
            action: 'shift.updated',
            entityType: 'shift',
            entityId: shift.id,
            before: snapshot,
            after: { ...snapshot, assignedMembershipId: to, version: shift.version + 1 },
            metadata: { tradeId: trade.id },
          });
        }
        await notifyTradeAs(this.notifications, tx, org, 'TRADE_APPROVED', after, {
          initiator: true,
          counterparty: true,
        });
        return { kind: 'approved' };
      },
    );

    if (outcome.kind === 'changed') {
      throw conflict('A shift in this exchange has changed, so the exchange was cancelled');
    }
    if (outcome.kind === 'ineligible') throw ineligible(outcome.check);
    return findTradeDto(this.prisma, org, tradeId);
  }

  /** PENDING -> REJECTED; both people are told and keep their shifts. Repeat -> 200. */
  async reject(org: OrgContext, tradeId: string, version: number): Promise<TradeDto> {
    const now = new Date();
    await runExpiring(this.prisma, async (tx) => {
      const trade = await lockTrade(tx, org.orgId, tradeId);
      if (await expireOrFlagIfExpired(tx, this.audit, this.notifications, trade, now)) {
        return TRADE_IS_EXPIRED;
      }
      if (trade.status === 'REJECTED' && trade.resolvedByMembershipId === org.membershipId) {
        return; // idempotent repeat
      }
      assertTradeTransition(trade.status, 'REJECTED');
      assertVersion(trade.version, version);
      const after = await resolveTrade(
        tx,
        this.audit,
        org,
        trade,
        { status: 'REJECTED', reason: 'REJECTED', audit: 'trade.rejected' },
        now,
      );
      await notifyTradeAs(this.notifications, tx, org, 'TRADE_REJECTED', after, {
        initiator: true,
        counterparty: true,
      });
    });
    return findTradeDto(this.prisma, org, tradeId);
  }

  /**
   * PENDING -> INVALIDATED inside the approve transaction: audited, and both people plus the
   * managers are told (the trade was PENDING). Assignments stay as they are.
   */
  private async invalidate(
    tx: Tx,
    org: OrgContext,
    trade: TradeRequest,
    reason: InvalidationReason,
    now: Date,
    failedRules?: { initiator: RuleCode[]; counterparty: RuleCode[] },
  ): Promise<void> {
    assertTradeTransition(trade.status, 'INVALIDATED');
    const after = await resolveTrade(
      tx,
      this.audit,
      org,
      trade,
      { status: 'INVALIDATED', reason, audit: 'trade.invalidated' },
      now,
      { reason, ...(failedRules ? { failedRules } : {}) },
    );
    await notifyTradeAs(
      this.notifications,
      tx,
      org,
      'TRADE_INVALIDATED',
      after,
      {
        initiator: true,
        counterparty: true,
        managers: await this.notifications.managerIds(tx, org.orgId),
      },
      { tradeReason: reason },
    );
  }

  /** Moves one locked shift from `from` to `to`; exactly one row or the whole swap rolls back. */
  private async reassign(
    tx: Tx,
    org: OrgContext,
    shift: ShiftWithSkills,
    from: string,
    to: string,
  ): Promise<void> {
    const { count } = await tx.shift.updateMany({
      where: {
        id: shift.id,
        organizationId: org.orgId,
        version: shift.version,
        assignedMembershipId: from,
        deletedAt: null,
      },
      data: { assignedMembershipId: to, version: { increment: 1 } },
    });
    if (count !== 1) {
      // Unreachable while the shift rows are locked; keep the writes conditional anyway.
      throw new DomainError('VERSION_CONFLICT', 'The shift was changed by someone else');
    }
  }
}
