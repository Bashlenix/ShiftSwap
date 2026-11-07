import { Injectable } from '@nestjs/common';
import {
  ACTIVE_TRADE_STATUSES,
  type NotificationType,
  type ProposeTradeInput,
  type TradeCheck,
  type TradeDto,
  type TradeSideCheck,
  type TradeStatus,
} from '@shiftswap/shared';
import { AuditService } from '../audit/audit.service';
import { DomainError } from '../common/domain-error';
import type { Prisma, TradeRequest } from '../generated/prisma/client';
import { EligibilityLoader, type LoadedCandidate } from '../matching/eligibility-loader';
import { checkTradeSide } from '../matching/trade';
import type { TargetShift } from '../matching/types';
import { NotificationsService } from '../notifications/notifications.service';
import { lockOpenOffersOf, lockShifts } from '../offers/offer-locks';
import { PrismaService } from '../prisma/prisma.service';
import type { OrgContext } from '../tenancy/org-context.decorator';
import { lockActiveTradesOf, lockMemberships, lockTrade } from './trade-locks';
import { notifyTrade, type TradeForNotice } from './trade-notifications';
import { TRADE_INITIAL_STATUS, assertTradeTransition } from './trade-state';
import { toTradeDto, tradeInclude, tradeSnapshot } from './trade-views';

type Tx = Prisma.TransactionClient;
export type TradeScope = 'mine' | 'review';

const MINE_LIMIT = 50;
const ACTIVE = [...ACTIVE_TRADE_STATUSES] as TradeStatus[];

const withNames = {
  ...tradeInclude,
  initiator: { select: { displayName: true } },
  counterparty: { select: { displayName: true } },
} satisfies Prisma.TradeRequestInclude;
type TradeWithNames = Prisma.TradeRequestGetPayload<{ include: typeof withNames }>;

const shiftWithSkills = { skills: { select: { skillId: true } } } satisfies Prisma.ShiftInclude;
type ShiftWithSkills = Prisma.ShiftGetPayload<{ include: typeof shiftWithSkills }>;

const notFound = () => new DomainError('NOT_FOUND', 'Not found');
const forbidden = (message: string) => new DomainError('FORBIDDEN', message);
const expired = () => new DomainError('TRADE_EXPIRED', 'This exchange has expired');
const conflict = (message: string) => new DomainError('TRADE_CONFLICT', message);
const notColleagueShift = () =>
  new DomainError('VALIDATION_FAILED', 'Request validation failed', {
    issues: [{ path: 'theirShiftId', message: 'Must be a colleague’s shift' }],
  });
const ineligible = (check: TradeCheck) =>
  new DomainError('TRADE_INELIGIBLE', 'This exchange breaks a scheduling rule', {
    initiator: check.initiator.failedRules,
    counterparty: check.counterparty.failedRules,
  });
const isManager = (org: OrgContext) => org.accessLevel !== 'EMPLOYEE';
const toDto = (row: TradeWithNames): TradeDto =>
  toTradeDto(row, {
    initiator: row.initiator.displayName,
    counterparty: row.counterparty.displayName,
  });

function assertVersion(current: number, expected: number): void {
  if (current !== expected) {
    throw new DomainError('VERSION_CONFLICT', 'The exchange was changed by someone else', {
      currentVersion: current,
    });
  }
}

/** The person each party action belongs to. */
type Party = 'initiator' | 'counterparty';

/**
 * Who may act: an uninvolved employee cannot see the trade at all (404, like GET /:id); a
 * manager or the other party can see it but may not take this party's action (403).
 */
function assertParty(org: OrgContext, trade: TradeRequest, party: Party): void {
  const me = org.membershipId;
  const involved = me === trade.initiatorMembershipId || me === trade.counterpartyMembershipId;
  if (!involved && !isManager(org)) throw notFound();
  const owner =
    party === 'initiator' ? trade.initiatorMembershipId : trade.counterpartyMembershipId;
  if (me !== owner) {
    throw forbidden(
      party === 'initiator'
        ? 'Only the person who proposed the exchange can do this'
        : 'Only the person asked can answer this exchange',
    );
  }
}

interface TradeParties {
  initiatorMembershipId: string;
  counterpartyMembershipId: string;
  initiatorShift: ShiftWithSkills;
  counterpartyShift: ShiftWithSkills;
}

/**
 * The trade's parties when both shifts are still the ones both people agreed to (same version,
 * same owner, not deleted); null when either changed.
 */
function partiesIfUnchanged(trade: TradeRequest, shifts: ShiftWithSkills[]): TradeParties | null {
  const x = shifts.find((s) => s.id === trade.initiatorShiftId);
  const y = shifts.find((s) => s.id === trade.counterpartyShiftId);
  if (!x || !y) return null;
  const unchanged =
    x.deletedAt === null &&
    y.deletedAt === null &&
    x.version === trade.initiatorShiftVersion &&
    y.version === trade.counterpartyShiftVersion &&
    x.assignedMembershipId === trade.initiatorMembershipId &&
    y.assignedMembershipId === trade.counterpartyMembershipId;
  if (!unchanged) return null;
  return {
    initiatorMembershipId: trade.initiatorMembershipId,
    counterpartyMembershipId: trade.counterpartyMembershipId,
    initiatorShift: x,
    counterpartyShift: y,
  };
}

/** A party's terminal action and what it stores. */
const PARTY_RESOLUTIONS = {
  DECLINE: { status: 'DECLINED', reason: 'DECLINED', audit: 'trade.declined' },
  CANCEL: { status: 'CANCELLED', reason: 'WITHDRAWN', audit: 'trade.cancelled' },
} as const;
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
    const row = await this.findTrade(org, tradeId);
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
      const check = await this.recheck(tx, org, parties);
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
      await this.notify(
        tx,
        org,
        'TRADE_PROPOSED',
        { ...trade, ...parties },
        { counterparty: true },
      );
      return { id: trade.id, created: true };
    });
    return { trade: toDto(await this.findTrade(org, id)), created };
  }

  /**
   * Counterparty consents. Eligibility is authoritative here: both final schedules are rechecked
   * under the trade -> open offers -> shifts -> memberships locks. A shift that changed since the
   * proposal, or now has an OPEN offer, is a TRADE_CONFLICT without a state change (Task 7 turns
   * a changed shift into INVALIDATED).
   */
  async accept(org: OrgContext, tradeId: string, version: number): Promise<TradeDto> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const trade = await lockTrade(tx, org.orgId, tradeId);
      assertParty(org, trade, 'counterparty');
      if (trade.status === 'PENDING_MANAGER_APPROVAL') return; // idempotent repeat
      assertVersion(trade.version, version);
      assertTradeTransition(trade.status, 'PENDING_MANAGER_APPROVAL');
      if (now >= trade.expiresAt) throw expired();

      const shiftIds = [trade.initiatorShiftId, trade.counterpartyShiftId];
      await lockOpenOffersOf(tx, org.orgId, shiftIds);
      await lockShifts(tx, org.orgId, shiftIds);
      const shifts = await tx.shift.findMany({
        where: { id: { in: shiftIds }, organizationId: org.orgId },
        include: shiftWithSkills,
      });
      const parties = partiesIfUnchanged(trade, shifts);
      if (!parties) throw conflict('A shift in this exchange has changed since it was proposed');
      const openOffers = await tx.offer.count({
        where: { organizationId: org.orgId, shiftId: { in: shiftIds }, status: 'OPEN' },
      });
      if (openOffers > 0) throw conflict('One of these shifts is now offered');
      await lockMemberships(tx, org.orgId, [
        trade.initiatorMembershipId,
        trade.counterpartyMembershipId,
      ]);
      const check = await this.recheck(tx, org, parties);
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
      await this.notify(
        tx,
        org,
        'TRADE_ACCEPTED',
        { ...after, ...parties },
        { initiator: true, managers: await this.notifications.managerIds(tx, org.orgId) },
      );
    });
    return toDto(await this.findTrade(org, tradeId));
  }

  /** Counterparty says no: PROPOSED -> DECLINED; the initiator is told. */
  async decline(org: OrgContext, tradeId: string, version: number): Promise<TradeDto> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const trade = await lockTrade(tx, org.orgId, tradeId);
      assertParty(org, trade, 'counterparty');
      if (trade.status === 'DECLINED') return; // idempotent repeat
      assertVersion(trade.version, version);
      assertTradeTransition(trade.status, 'DECLINED');
      if (now >= trade.expiresAt) throw expired();
      const after = await this.resolveByParty(tx, org, trade, 'DECLINE', now);
      await this.notify(tx, org, 'TRADE_DECLINED', after, { initiator: true });
    });
    return toDto(await this.findTrade(org, tradeId));
  }

  /** Initiator withdraws (PROPOSED or PENDING): counterparty told, managers only if PENDING. */
  async cancel(org: OrgContext, tradeId: string, version: number): Promise<TradeDto> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const trade = await lockTrade(tx, org.orgId, tradeId);
      assertParty(org, trade, 'initiator');
      if (trade.status === 'CANCELLED') return; // idempotent repeat
      assertVersion(trade.version, version);
      assertTradeTransition(trade.status, 'CANCELLED');
      if (now >= trade.expiresAt) throw expired();
      const after = await this.resolveByParty(tx, org, trade, 'CANCEL', now);
      const wasPending = trade.status === 'PENDING_MANAGER_APPROVAL';
      await this.notify(tx, org, 'TRADE_CANCELLED', after, {
        counterparty: true,
        managers: wasPending ? await this.notifications.managerIds(tx, org.orgId) : [],
      });
    });
    return toDto(await this.findTrade(org, tradeId));
  }

  /* ------------------------------------------------------------------ helpers */

  /** Terminal transition by a party (decline or cancel), audited as `trade.<declined|cancelled>`. */
  private async resolveByParty(
    tx: Tx,
    org: OrgContext,
    trade: TradeRequest,
    action: PartyResolution,
    now: Date,
  ) {
    const { status, reason, audit } = PARTY_RESOLUTIONS[action];
    const after = await tx.tradeRequest.update({
      where: { id: trade.id },
      data: {
        status,
        resolutionReason: reason,
        resolvedByMembershipId: org.membershipId,
        resolvedAt: now,
        version: { increment: 1 },
      },
      include: tradeInclude,
    });
    await this.audit.record(tx, {
      orgId: org.orgId,
      actorMembershipId: org.membershipId,
      action: audit,
      entityType: 'trade',
      entityId: trade.id,
      before: tradeSnapshot(trade),
      after: tradeSnapshot(after),
    });
    return after;
  }

  /** TRADE_* notifications in this org, caused by the calling member. */
  private notify(
    tx: Tx,
    org: OrgContext,
    type: NotificationType,
    trade: TradeForNotice,
    to: Parameters<typeof notifyTrade>[5],
  ): Promise<void> {
    return notifyTrade(this.notifications, tx, org.orgId, type, trade, to, org.membershipId);
  }

  /**
   * Both final schedules: the initiator against the counterparty's shift with their own shift
   * removed, and vice versa. One loader call per side (each person's week around the shift they
   * receive). Read-only; callers hold the locks they need.
   */
  private async recheck(db: Tx, org: OrgContext, t: TradeParties): Promise<TradeCheck> {
    const toInitiator = EligibilityLoader.toTargetShift(t.counterpartyShift);
    const toCounterparty = EligibilityLoader.toTargetShift(t.initiatorShift);
    const a = await this.loader.load(db, org, toInitiator, [t.initiatorMembershipId]);
    const b = await this.loader.load(db, org, toCounterparty, [t.counterpartyMembershipId]);
    const initiator = toSideCheck(a.get(t.initiatorMembershipId), t.initiatorShift.id, toInitiator);
    const counterparty = toSideCheck(
      b.get(t.counterpartyMembershipId),
      t.counterpartyShift.id,
      toCounterparty,
    );
    return { initiator, counterparty, ready: initiator.eligible && counterparty.eligible };
  }

  private async findTrade(org: OrgContext, tradeId: string): Promise<TradeWithNames> {
    const row = await this.prisma.tradeRequest.findFirst({
      where: { id: tradeId, organizationId: org.orgId },
      include: withNames,
    });
    if (!row) throw notFound();
    return row;
  }
}

function toSideCheck(
  entry: LoadedCandidate | undefined,
  outgoingShiftId: string,
  incoming: TargetShift,
): TradeSideCheck {
  if (!entry) return { eligible: false, failedRules: ['NOT_ACTIVE'] };
  const r = checkTradeSide({ ctx: entry.ctx, outgoingShiftId, incoming });
  return { eligible: r.eligible, failedRules: [...r.failedRules] };
}
