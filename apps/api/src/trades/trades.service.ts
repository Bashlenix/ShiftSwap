import { Injectable, Logger } from '@nestjs/common';
import type {
  ProposeTradeInput,
  TradeDto,
  TradeOptionDto,
  TradeReviewDto,
} from '@shiftswap/shared';
import { AuditService } from '../audit/audit.service';
import { DomainError } from '../common/domain-error';
import type { Prisma, TradeRequest } from '../generated/prisma/client';
import { EligibilityLoader } from '../matching/eligibility-loader';
import { selectTradeOptions } from '../matching/trade-options';
import { isOpenToExchange } from '../shifts/shift-mapper';
import { NotificationsService } from '../notifications/notifications.service';
import { lockOpenOffersOf, lockShifts } from '../offers/offer-locks';
import { PrismaService } from '../prisma/prisma.service';
import type { OrgContext } from '../tenancy/org-context.decorator';
import {
  ACTIVE_STATUSES,
  activeTradeWhere,
  lockActiveTradesOf,
  lockMemberships,
  lockTrade,
} from './trade-locks';
import {
  assertOwnShift,
  assertParty,
  assertVersion,
  conflict,
  expired,
  forbidden,
  ineligible,
  isManager,
  notFound,
  tradeExpiresAt,
  type TradeParties,
} from './trade-rules';
import { TRADE_INITIAL_STATUS, assertTradeTransition, isActiveTrade } from './trade-state';
import {
  findTrade,
  expireOrFlagIfExpired,
  expireTrade,
  findTradeDto,
  invalidateTrade,
  lockTradeParties,
  notifyTradeAs,
  recheckTrade,
  resolveTrade,
  runExpiring,
  shiftHolds,
  TRADE_IS_EXPIRED,
  type TradeResolution,
} from './trade-steps';
import { shiftWithSkills, toDto, toTradeOptionDto, tradeSnapshot, withNames } from './trade-views';

type Tx = Prisma.TransactionClient;
export type TradeScope = 'mine' | 'review';

const MINE_LIMIT = 50;
const OPTIONS_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
/**
 * Safety bound on candidate shifts examined for one options request. Applied in start-time
 * order, so in a very large org only the earliest 1000 shifts in the window are considered.
 */
const OPTIONS_CANDIDATE_LIMIT = 1000;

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
  private readonly logger = new Logger(TradesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly loader: EligibilityLoader,
    private readonly notifications: NotificationsService,
  ) {}

  /* ------------------------------------------------------------------ reads */

  /**
   * The caller's own trades (initiator or counterparty), newest first: EVERY active one (they
   * hold shifts and may need an action, so they must never fall off the list), then the newest
   * finished ones while the total stays within MINE_LIMIT.
   */
  async list(org: OrgContext): Promise<TradeDto[]> {
    const mine = {
      organizationId: org.orgId,
      OR: [
        { initiatorMembershipId: org.membershipId },
        { counterpartyMembershipId: org.membershipId },
      ],
    } satisfies Prisma.TradeRequestWhereInput;
    const orderBy = [{ createdAt: 'desc' }, { id: 'desc' }] as const;
    const active = await this.prisma.tradeRequest.findMany({
      where: { ...mine, status: { in: ACTIVE_STATUSES } },
      include: withNames,
      orderBy: [...orderBy],
    });
    const finished = await this.prisma.tradeRequest.findMany({
      where: { ...mine, status: { notIn: ACTIVE_STATUSES } },
      include: withNames,
      orderBy: [...orderBy],
      take: Math.max(0, MINE_LIMIT - active.length),
    });
    return [...active, ...finished]
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      )
      .map(toDto);
  }

  /**
   * Manager view: every active trade (no cap, as the spec has none) with a live `recheck` of
   * both final schedules. Read-only: no locks, no state change. One recheck per trade (2 loader
   * calls = 8 queries), run sequentially on purpose: each loader call has its own target shift
   * so the calls cannot be merged, and parallel calls would exhaust the connection pool.
   * Active trades are few (each holds two shifts until it expires), so the cost stays linear
   * in a small number.
   */
  async review(org: OrgContext): Promise<TradeReviewDto[]> {
    if (!isManager(org)) throw forbidden('Insufficient access level');
    const rows = await this.prisma.tradeRequest.findMany({
      where: activeTradeWhere(org.orgId),
      include: withNames,
      orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
    });
    const out: TradeReviewDto[] = [];
    for (const row of rows) {
      const recheck = await recheckTrade(this.loader, this.prisma, org, {
        initiatorMembershipId: row.initiatorMembershipId,
        counterpartyMembershipId: row.counterpartyMembershipId,
        initiatorShift: row.initiatorShift,
        counterpartyShift: row.counterpartyShift,
      });
      out.push({ ...toDto(row), recheck });
    }
    return out;
  }

  /**
   * Suggested exchanges for one of the caller's shifts (max 8, ranked by mutual score). Read-only. About 11
   * queries regardless of org size: the caller's shift (2), its open offer / active trade
   * checks (2, parallel), candidate shifts with skills, owner names and the exchange opt-in column (3), and ONE loader call
   * (4) for every active member, with a window covering all candidates, so the caller's and
   * every owner's schedule come from the same load (no per-candidate queries).
   */
  async options(org: OrgContext, shiftId: string): Promise<TradeOptionDto[]> {
    const now = new Date();
    const mine = assertOwnShift(
      org,
      await this.prisma.shift.findFirst({
        where: { id: shiftId, organizationId: org.orgId, deletedAt: null },
        include: shiftWithSkills,
      }),
    );
    if (now >= tradeExpiresAt(org, [mine.startAt])) throw expired();
    if ((await shiftHolds(this.prisma, org.orgId, [shiftId])).held) {
      throw conflict('This shift is already offered or in another exchange');
    }

    const from = new Date(now.getTime() + org.leadTimeMin * 60_000);
    const to = new Date(now.getTime() + OPTIONS_WINDOW_MS);
    const rows = await this.prisma.shift.findMany({
      where: {
        organizationId: org.orgId,
        deletedAt: null,
        assignedMembershipId: { not: org.membershipId },
        startAt: { gt: from, lte: to },
        offers: { none: { status: 'OPEN' } },
        initiatorTrades: { none: activeTradeWhere(org.orgId) },
        counterpartyTrades: { none: activeTradeWhere(org.orgId) },
      },
      include: { ...shiftWithSkills, assignedMembership: { select: { displayName: true } } },
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
      take: OPTIONS_CANDIDATE_LIMIT,
    });

    const target = EligibilityLoader.toTargetShift(mine);
    const loaded = await this.loader.load(this.prisma, org, target, undefined, {
      window: { startAt: from, endAt: to },
    });
    return selectTradeOptions(
      loaded.get(org.membershipId),
      target,
      rows.flatMap((r) =>
        r.assignedMembership && r.assignedMembershipId
          ? [
              {
                shift: { ...EligibilityLoader.toTargetShift(r), location: r.location },
                ownerMembershipId: r.assignedMembershipId,
                ownerName: r.assignedMembership.displayName,
                owner: loaded.get(r.assignedMembershipId),
                ownerInterested: isOpenToExchange(r),
              },
            ]
          : [],
      ),
      org.timezone,
    ).map(({ candidate, score }) => toTradeOptionDto(candidate, score));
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
   * authoritative; so is the open-offer re-read, because offer creation also refuses shifts in
   * an active trade under the shift lock. The partial unique indexes are the last guard (P2002 ->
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
      const myRow = shifts.find((s) => s.id === input.myShiftId);
      const theirs = shifts.find((s) => s.id === input.theirShiftId);
      if (!myRow || !theirs) throw notFound();
      const mine = assertOwnShift(org, myRow);
      const counterpartyId = theirs.assignedMembershipId;
      if (counterpartyId === null || counterpartyId === org.membershipId) {
        throw notColleagueShift();
      }
      await lockMemberships(tx, org.orgId, [org.membershipId, counterpartyId]);

      const expiresAt = tradeExpiresAt(org, [mine.startAt, theirs.startAt]);
      if (now >= expiresAt) throw expired();

      const { active, held } = await shiftHolds(tx, org.orgId, shiftIds);
      const replay = active.find(
        (t) =>
          t.initiatorShiftId === mine.id &&
          t.counterpartyShiftId === theirs.id &&
          t.initiatorMembershipId === org.membershipId,
      );
      if (replay) return { id: replay.id, created: false };
      if (held) {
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
   * under the trade -> open offers -> shifts -> memberships locks. A shift that changed or was
   * deleted since the proposal turns the trade INVALIDATED (committed; the initiator is told,
   * the acting counterparty gets the 409) and answers 409 TRADE_CONFLICT after the commit, like
   * approve. A shift that now has an OPEN offer is a TRADE_CONFLICT without a state change.
   */
  async accept(org: OrgContext, tradeId: string, version: number): Promise<TradeDto> {
    const now = new Date();
    const outcome = await runExpiring(
      this.prisma,
      async (tx): Promise<'accepted' | 'changed' | typeof TRADE_IS_EXPIRED> => {
        const trade = await lockTrade(tx, org.orgId, tradeId);
        assertParty(org, trade, 'counterparty');
        if (await expireOrFlagIfExpired(tx, this.audit, this.notifications, trade, now)) {
          return TRADE_IS_EXPIRED;
        }
        if (trade.status === 'PENDING_MANAGER_APPROVAL') return 'accepted'; // idempotent repeat
        assertVersion(trade.version, version);
        assertTradeTransition(trade.status, 'PENDING_MANAGER_APPROVAL');

        const { match, openOffers } = await lockTradeParties(tx, org, trade);
        if (!match.ok) {
          // Committed, then 409 below: throwing here would roll the invalidation back.
          await invalidateTrade(tx, this.audit, this.notifications, org, trade, match.reason, now);
          return 'changed';
        }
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
        return 'accepted';
      },
    );
    if (outcome === 'changed') {
      throw conflict('A shift in this exchange has changed, so the exchange was cancelled');
    }
    return findTradeDto(this.prisma, org, tradeId);
  }

  /**
   * Counterparty says no: PROPOSED -> DECLINED, or withdraws the consent they gave while it waits
   * for a manager: PENDING -> DECLINED. The initiator is told; the managers too if it was PENDING
   * (the exchange leaves their review list).
   */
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
      const wasPending = trade.status === 'PENDING_MANAGER_APPROVAL';
      await notifyTradeAs(this.notifications, tx, org, 'TRADE_DECLINED', after, {
        initiator: true,
        managers: wasPending ? await this.notifications.managerIds(tx, org.orgId) : [],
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
   * Batch expiry (scheduler), across orgs. Unlike OffersService.expireDue (one transaction), it
   * reads the due active trade ids (ascending), then expires each in ITS OWN transaction: the row
   * is re-locked with FOR UPDATE SKIP LOCKED (a trade in the middle of an approve is skipped and left to the next
   * sweep or lazy expiry), re-checked, and expired with audit and notifications. A row that
   * throws is logged and skipped; the trades already expired stay committed. Takes no shift or
   * membership locks: assignments never change on expiry.
   */
  async expireDue(now: Date): Promise<number> {
    const due = await this.prisma.tradeRequest.findMany({
      where: { status: { in: ACTIVE_STATUSES }, expiresAt: { lte: now } },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    const managersByOrg = new Map<string, string[]>();
    let expiredCount = 0;
    for (const { id } of due) {
      try {
        const expired = await this.prisma.$transaction(async (tx) => {
          const locked = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM "trade_requests" WHERE id = ${id} FOR UPDATE SKIP LOCKED`;
          if (locked.length === 0) return false;
          const row = await tx.tradeRequest.findUniqueOrThrow({ where: { id } });
          // Per-row guard: it may have been resolved since the id read.
          if (!isActiveTrade(row.status) || row.expiresAt > now) return false;
          await expireTrade(tx, this.audit, this.notifications, row, now, managersByOrg);
          return true;
        });
        if (expired) expiredCount += 1;
      } catch (err) {
        this.logger.error(
          `Trade expiry failed for ${id}; skipped until the next sweep`,
          err instanceof Error ? err.stack : String(err),
        );
      }
    }
    return expiredCount;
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
