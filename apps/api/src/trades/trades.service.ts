import { Injectable } from '@nestjs/common';
import {
  ACTIVE_TRADE_STATUSES,
  type ProposeTradeInput,
  type TradeDto,
  type TradeStatus,
} from '@shiftswap/shared';
import { AuditService } from '../audit/audit.service';
import { DomainError } from '../common/domain-error';
import type { Prisma, TradeRequest } from '../generated/prisma/client';
import { EligibilityLoader } from '../matching/eligibility-loader';
import { NotificationsService } from '../notifications/notifications.service';
import { lockOpenOffersOf, lockShifts } from '../offers/offer-locks';
import { PrismaService } from '../prisma/prisma.service';
import type { OrgContext } from '../tenancy/org-context.decorator';
import { lockActiveTradesOf, lockMemberships, lockTrade } from './trade-locks';
import {
  assertParty,
  assertVersion,
  conflict,
  expired,
  forbidden,
  ineligible,
  isManager,
  notFound,
  type TradeParties,
} from './trade-rules';
import { TRADE_INITIAL_STATUS, assertTradeTransition, isActiveTrade } from './trade-state';
import {
  findTrade,
  expireOrFlagIfExpired,
  expireTrade,
  findTradeDto,
  lockTradeParties,
  notifyTradeAs,
  recheckTrade,
  resolveTrade,
  runExpiring,
  TRADE_IS_EXPIRED,
  type TradeResolution,
} from './trade-steps';
import { shiftWithSkills, toDto, tradeSnapshot, withNames } from './trade-views';

type Tx = Prisma.TransactionClient;
export type TradeScope = 'mine' | 'review';

const MINE_LIMIT = 50;
const ACTIVE = [...ACTIVE_TRADE_STATUSES] as TradeStatus[];

const notColleagueShift = () =>
  new DomainError('VALIDATION_FAILED', 'Request validation failed', {
    issues: [{ path: 'theirShiftId', message: 'Must be a colleague’s shift' }],
  });

/** A party's terminal action and what it stores. */
const PARTY_RESOLUTIONS = {
  DECLINE: { status: 'DECLINED', reason: 'DECLINED', audit: 'trade.declined' },
  CANCEL: { status: 'CANCELLED', reason: 'WITHDRAWN', audit: 'trade.cancelled' },
} as const satisfies Record<string, TradeResolution>;
type PartyResolution = keyof typeof PARTY_RESOLUTIONS;

@Injectable()
export class TradesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly loader: EligibilityLoader,
    private readonly notifications: NotificationsService,
  ) {}

  /* ------------------------------------------------------------------ reads */

  async list(org: OrgContext, scope: TradeScope): Promise<TradeDto[]> {
    if (scope === 'review') {
      if (!isManager(org)) throw forbidden('Insufficient access level');
      const rows = await this.prisma.tradeRequest.findMany({
        where: { organizationId: org.orgId, status: { in: ACTIVE } },
        include: withNames,
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
      });
      return rows.map(toDto);
    }
    const rows = await this.prisma.tradeRequest.findMany({
      where: {
        organizationId: org.orgId,
        OR: [
          { initiatorMembershipId: org.membershipId },
          { counterpartyMembershipId: org.membershipId },
        ],
      },
      include: withNames,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: MINE_LIMIT,
    });
    return rows.map(toDto);
  }

  /** The two parties and managers see a trade; anyone else gets 404. */
  async get(org: OrgContext, tradeId: string): Promise<TradeDto> {
    const row = await findTrade(this.prisma, org, tradeId);
    const involved =
      row.initiatorMembershipId === org.membershipId ||
      row.counterpartyMembershipId === org.membershipId;
    if (!involved && !isManager(org)) throw notFound();
    return toDto(row);
  }

  /* ------------------------------------------------------------------ writes */

  /**
   * "My shift X for your shift Y". Lock order: active trades of both shifts -> open offers of
   * both shifts -> both shifts -> both memberships (each one statement, ascending id). New trades
   * are only created under the shift lock, so the active-trade re-read after the shift locks is
   * authoritative; the open-offer re-read is best effort until offer creation also refuses
   * shifts in an active trade (Task 7). The partial unique indexes are the last guard (P2002 ->
   * TRADE_CONFLICT). `created` tells the controller 201 vs 200 (replay).
   */
  async propose(
    org: OrgContext,
    input: ProposeTradeInput,
  ): Promise<{ trade: TradeDto; created: boolean }> {
    if (input.myShiftId === input.theirShiftId) throw notColleagueShift();
    const now = new Date();
    const shiftIds = [input.myShiftId, input.theirShiftId];

    const { id, created } = await this.prisma.$transaction(async (tx) => {
      await lockActiveTradesOf(tx, org.orgId, shiftIds);
      await lockOpenOffersOf(tx, org.orgId, shiftIds);
      await lockShifts(tx, org.orgId, shiftIds);
      const shifts = await tx.shift.findMany({
        where: { id: { in: shiftIds }, organizationId: org.orgId, deletedAt: null },
        include: shiftWithSkills,
      });
      const mine = shifts.find((s) => s.id === input.myShiftId);
      const theirs = shifts.find((s) => s.id === input.theirShiftId);
      if (!mine || !theirs) throw notFound();
      if (mine.assignedMembershipId !== org.membershipId) {
        throw forbidden('You can only offer your own shift in an exchange');
      }
      const counterpartyId = theirs.assignedMembershipId;
      if (counterpartyId === null || counterpartyId === org.membershipId) {
        throw notColleagueShift();
      }
      await lockMemberships(tx, org.orgId, [org.membershipId, counterpartyId]);

      const expiresAt = new Date(
        Math.min(mine.startAt.getTime(), theirs.startAt.getTime()) - org.leadTimeMin * 60_000,
      );
      if (now >= expiresAt) throw expired();

      const active = await tx.tradeRequest.findMany({
        where: {
          organizationId: org.orgId,
          status: { in: ACTIVE },
          OR: [{ initiatorShiftId: { in: shiftIds } }, { counterpartyShiftId: { in: shiftIds } }],
        },
        select: {
          id: true,
          initiatorShiftId: true,
          counterpartyShiftId: true,
          initiatorMembershipId: true,
        },
      });
      const replay = active.find(
        (t) =>
          t.initiatorShiftId === mine.id &&
          t.counterpartyShiftId === theirs.id &&
          t.initiatorMembershipId === org.membershipId,
      );
      if (replay) return { id: replay.id, created: false };
      const openOffers = await tx.offer.count({
        where: { organizationId: org.orgId, shiftId: { in: shiftIds }, status: 'OPEN' },
      });
      if (active.length > 0 || openOffers > 0) {
        throw conflict('One of these shifts is already offered or in another exchange');
      }

      const parties: TradeParties = {
        initiatorMembershipId: org.membershipId,
        counterpartyMembershipId: counterpartyId,
        initiatorShift: mine,
        counterpartyShift: theirs,
      };
      const check = await recheckTrade(this.loader, tx, org, parties);
      if (!check.ready) throw ineligible(check);

      const trade = await tx.tradeRequest.create({
        data: {
          organizationId: org.orgId,
          initiatorMembershipId: org.membershipId,
          counterpartyMembershipId: counterpartyId,
          initiatorShiftId: mine.id,
          counterpartyShiftId: theirs.id,
          initiatorShiftVersion: mine.version,
          counterpartyShiftVersion: theirs.version,
          status: TRADE_INITIAL_STATUS,
          expiresAt,
          initiatorConsentedAt: now,
        },
      });
      await this.audit.record(tx, {
        orgId: org.orgId,
        actorMembershipId: org.membershipId,
        action: 'trade.proposed',
        entityType: 'trade',
        entityId: trade.id,
        after: tradeSnapshot(trade),
      });
      await notifyTradeAs(
        this.notifications,
        tx,
        org,
        'TRADE_PROPOSED',
        { ...trade, ...parties },
        { counterparty: true },
      );
      return { id: trade.id, created: true };
    });
    return { trade: await findTradeDto(this.prisma, org, id), created };
  }

  /**
   * Counterparty consents. Eligibility is authoritative here: both final schedules are rechecked
   * under the trade -> open offers -> shifts -> memberships locks. A shift that changed since the
   * proposal, or now has an OPEN offer, is a TRADE_CONFLICT without a state change (Task 7 turns
   * a changed shift into INVALIDATED).
   */
  async accept(org: OrgContext, tradeId: string, version: number): Promise<TradeDto> {
    const now = new Date();
    await runExpiring(this.prisma, async (tx) => {
      const trade = await lockTrade(tx, org.orgId, tradeId);
      assertParty(org, trade, 'counterparty');
      if (await expireOrFlagIfExpired(tx, this.audit, this.notifications, trade, now)) {
        return TRADE_IS_EXPIRED;
      }
      if (trade.status === 'PENDING_MANAGER_APPROVAL') return; // idempotent repeat
      assertVersion(trade.version, version);
      assertTradeTransition(trade.status, 'PENDING_MANAGER_APPROVAL');

      const { match, openOffers } = await lockTradeParties(tx, org, trade);
      if (!match.ok) throw conflict('A shift in this exchange has changed since it was proposed');
      const parties = match.parties;
      if (openOffers > 0) throw conflict('One of these shifts is now offered');
      const check = await recheckTrade(this.loader, tx, org, parties);
      if (!check.ready) throw ineligible(check);

      const after = await tx.tradeRequest.update({
        where: { id: tradeId },
        data: {
          status: 'PENDING_MANAGER_APPROVAL',
          counterpartyConsentedAt: now,
          version: { increment: 1 },
        },
      });
      await this.audit.record(tx, {
        orgId: org.orgId,
        actorMembershipId: org.membershipId,
        action: 'trade.accepted',
        entityType: 'trade',
        entityId: tradeId,
        before: tradeSnapshot(trade),
        after: tradeSnapshot(after),
      });
      await notifyTradeAs(
        this.notifications,
        tx,
        org,
        'TRADE_ACCEPTED',
        { ...after, ...parties },
        { initiator: true, managers: await this.notifications.managerIds(tx, org.orgId) },
      );
    });
    return findTradeDto(this.prisma, org, tradeId);
  }

  /** Counterparty says no: PROPOSED -> DECLINED; the initiator is told. */
  async decline(org: OrgContext, tradeId: string, version: number): Promise<TradeDto> {
    const now = new Date();
    await runExpiring(this.prisma, async (tx) => {
      const trade = await lockTrade(tx, org.orgId, tradeId);
      assertParty(org, trade, 'counterparty');
      if (await expireOrFlagIfExpired(tx, this.audit, this.notifications, trade, now)) {
        return TRADE_IS_EXPIRED;
      }
      if (trade.status === 'DECLINED') return; // idempotent repeat
      assertVersion(trade.version, version);
      assertTradeTransition(trade.status, 'DECLINED');
      const after = await this.resolveByParty(tx, org, trade, 'DECLINE', now);
      await notifyTradeAs(this.notifications, tx, org, 'TRADE_DECLINED', after, {
        initiator: true,
      });
    });
    return findTradeDto(this.prisma, org, tradeId);
  }

  /** Initiator withdraws (PROPOSED or PENDING): counterparty told, managers only if PENDING. */
  async cancel(org: OrgContext, tradeId: string, version: number): Promise<TradeDto> {
    const now = new Date();
    await runExpiring(this.prisma, async (tx) => {
      const trade = await lockTrade(tx, org.orgId, tradeId);
      assertParty(org, trade, 'initiator');
      if (await expireOrFlagIfExpired(tx, this.audit, this.notifications, trade, now)) {
        return TRADE_IS_EXPIRED;
      }
      if (trade.status === 'CANCELLED') return; // idempotent repeat
      assertVersion(trade.version, version);
      assertTradeTransition(trade.status, 'CANCELLED');
      const after = await this.resolveByParty(tx, org, trade, 'CANCEL', now);
      const wasPending = trade.status === 'PENDING_MANAGER_APPROVAL';
      await notifyTradeAs(this.notifications, tx, org, 'TRADE_CANCELLED', after, {
        counterparty: true,
        managers: wasPending ? await this.notifications.managerIds(tx, org.orgId) : [],
      });
    });
    return findTradeDto(this.prisma, org, tradeId);
  }

  /* ------------------------------------------------------------------ expiry */

  /**
   * Batch expiry (scheduler), across orgs like OffersService.expireDue: locks due active trades
   * with FOR UPDATE SKIP LOCKED (ascending id; a trade in the middle of an approve is skipped
   * and left to the next sweep or lazy expiry), expires each with audit and notifications.
   * Takes no shift or membership locks: assignments never change on expiry.
   */
  async expireDue(now: Date): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "trade_requests"
         WHERE status = ANY(${ACTIVE}::"TradeStatus"[]) AND expires_at <= ${now}
         ORDER BY id FOR UPDATE SKIP LOCKED`;
      if (due.length === 0) return 0;
      const rows = await tx.tradeRequest.findMany({
        where: { id: { in: due.map((r) => r.id) } },
        orderBy: { id: 'asc' },
      });
      const managersByOrg = new Map<string, string[]>();
      let expiredCount = 0;
      for (const row of rows) {
        // Per-row guard: never let one odd row roll back the whole cross-org sweep.
        if (!isActiveTrade(row.status) || row.expiresAt > now) continue;
        await expireTrade(tx, this.audit, this.notifications, row, now, managersByOrg);
        expiredCount += 1;
      }
      return expiredCount;
    });
  }

  /* ------------------------------------------------------------------ helpers */

  /** Terminal transition by a party (decline or cancel), audited as `trade.<declined|cancelled>`. */
  private resolveByParty(
    tx: Tx,
    org: OrgContext,
    trade: TradeRequest,
    action: PartyResolution,
    now: Date,
  ) {
    return resolveTrade(tx, this.audit, org, trade, PARTY_RESOLUTIONS[action], now);
  }
}
