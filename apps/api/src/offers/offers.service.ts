import { Injectable } from '@nestjs/common';
import type {
  AcceptanceDto,
  ApproveOfferInput,
  CreateOfferInput,
  OfferDetailDto,
  OfferSummaryDto,
  RankedAcceptanceDto,
} from '@shiftswap/shared';
import { AuditService } from '../audit/audit.service';
import { DomainError } from '../common/domain-error';
import { assertSelfApprovalAllowed } from '../common/self-approval';
import { Prisma } from '../generated/prisma/client';
import { checkEligibility } from '../matching/eligibility';
import { EligibilityLoader } from '../matching/eligibility-loader';
import { rankByScore, scoreCandidate, type ScoreResult } from '../matching/ranking';
import { durationMin } from '../matching/time';
import type { TargetShift } from '../matching/types';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { ShiftsService } from '../shifts/shifts.service';
import type { OrgContext } from '../tenancy/org-context.decorator';
import { activeTradeIdsOf, lockActiveTradesOf } from '../trades/trade-locks';
import { closePending, closePendingRows } from './offer-lifecycle';
import { offerPayload } from './offer-notifications';
import { lockMembership, lockOffer, lockShift } from './offer-locks';
import {
  ACCEPTANCE_INITIAL_STATUS,
  OFFER_INITIAL_STATUS,
  assertAcceptanceTransition,
  assertOfferTransition,
} from './offer-state';
import {
  offerAudit,
  offerInclude,
  toAcceptanceDto,
  toOfferDetail,
  toOfferSummary,
  type OfferRow,
} from './offer-views';

type Tx = Prisma.TransactionClient;
export type OfferScope = 'eligible' | 'mine' | 'review';

const MINE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

const notFound = () => new DomainError('NOT_FOUND', 'Not found');
const expired = () => new DomainError('OFFER_EXPIRED', 'The offer has expired');
const owners = (offer: { originalOwnerMembershipId: string | null }): string[] =>
  offer.originalOwnerMembershipId ? [offer.originalOwnerMembershipId] : [];
const isManager = (org: OrgContext) => org.accessLevel !== 'EMPLOYEE';

/**
 * Under the offer lock: EXPIRED (or OPEN but past expiresAt) -> 409 OFFER_EXPIRED,
 * any other non-OPEN status -> 409 INVALID_TRANSITION.
 */
function assertStillOpen(offer: { status: string; expiresAt: Date }, now: Date): void {
  if (offer.status === 'EXPIRED') throw expired();
  if (offer.status !== 'OPEN') {
    throw new DomainError('INVALID_TRANSITION', `The offer is ${offer.status.toLowerCase()}`);
  }
  if (now >= offer.expiresAt) throw expired();
}

function assertVersion(current: number, expected: number): void {
  if (current !== expected) {
    throw new DomainError('VERSION_CONFLICT', 'The offer was changed by someone else', {
      currentVersion: current,
    });
  }
}

@Injectable()
export class OffersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly loader: EligibilityLoader,
    private readonly shifts: ShiftsService,
    private readonly notifications: NotificationsService,
  ) {}

  /* ------------------------------------------------------------------ expiry */

  /**
   * Lazy expiry in its own transaction (commits before the caller's write).
   * OPEN and `now >= expiresAt` -> EXPIRED, PENDING acceptances -> NOT_SELECTED.
   * Returns true when this call expired the offer.
   */
  async expireIfDue(orgId: string, offerId: string, now: Date): Promise<boolean> {
    // Cheap unlocked pre-check: most writes hit an offer that is not due.
    const peek = await this.prisma.offer.findFirst({
      where: { id: offerId, organizationId: orgId },
      select: { status: true, expiresAt: true },
    });
    if (!peek || peek.status !== 'OPEN' || now < peek.expiresAt) return false;

    return this.prisma.$transaction(async (tx) => {
      await lockOffer(tx, orgId, offerId);
      const offer = await tx.offer.findUniqueOrThrow({ where: { id: offerId } });
      if (offer.status !== 'OPEN' || now < offer.expiresAt) return false;
      assertOfferTransition(offer.kind, offer.status, 'EXPIRED');
      const after = await tx.offer.update({
        where: { id: offerId },
        data: { status: 'EXPIRED', resolvedAt: now, version: { increment: 1 } },
      });
      const notSelected = await closePending(tx, offerId);
      await this.audit.record(tx, {
        orgId,
        actorMembershipId: null,
        action: 'offer.expired',
        entityType: 'offer',
        entityId: offerId,
        before: offerAudit(offer),
        after: offerAudit(after),
        metadata: { notSelectedAcceptanceIds: notSelected },
      });
      await this.notifyExpired(tx, orgId, after);
      return true;
    });
  }

  /**
   * Scheduler sweep over all orgs (system job): locks every due OPEN offer ascending by id with
   * SKIP LOCKED, expires exactly those with a conditional UPDATE, then PENDING -> NOT_SELECTED
   * and an `offer.expired` audit row per offer, all in one transaction. Taking the locks in id
   * order (like deactivation and the lead-time recompute) avoids deadlocks; an offer whose lock
   * is held (e.g. an approve in progress) is skipped and left to the next sweep or lazy expiry.
   */
  async expireDue(now: Date): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "offers"
         WHERE status = 'OPEN' AND expires_at <= ${now}
         ORDER BY id FOR UPDATE SKIP LOCKED`;
      if (due.length === 0) return 0;
      const updated = await tx.$queryRaw<{ id: string; organization_id: string }[]>`
        UPDATE "offers"
           SET status = 'EXPIRED', version = version + 1, resolved_at = ${now}, updated_at = ${now}
         WHERE id = ANY(${due.map((r) => r.id)}::text[]) AND status = 'OPEN'
        RETURNING id, organization_id`;
      const rows = [...updated].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const managersByOrg = new Map<string, string[]>();
      for (const row of rows) {
        const after = await tx.offer.findUniqueOrThrow({ where: { id: row.id } });
        const notSelected = await closePending(tx, row.id);
        await this.audit.record(tx, {
          orgId: row.organization_id,
          actorMembershipId: null,
          action: 'offer.expired',
          entityType: 'offer',
          entityId: row.id,
          before: { ...offerAudit(after), status: 'OPEN', version: after.version - 1 },
          after: offerAudit(after),
          metadata: { notSelectedAcceptanceIds: notSelected },
        });
        await this.notifyExpired(tx, row.organization_id, after, managersByOrg);
      }
      return rows.length;
    });
  }

  /* ------------------------------------------------------------------ reads */

  async list(org: OrgContext, scope: OfferScope): Promise<OfferSummaryDto[]> {
    const now = new Date();
    const include = offerInclude(org.membershipId);
    const orderBy = [{ shift: { startAt: 'asc' as const } }, { id: 'asc' as const }];

    if (scope === 'mine') {
      const rows = await this.prisma.offer.findMany({
        where: {
          organizationId: org.orgId,
          createdAt: { gte: new Date(now.getTime() - MINE_WINDOW_MS) },
          OR: [
            { originalOwnerMembershipId: org.membershipId },
            { acceptances: { some: { membershipId: org.membershipId } } },
          ],
        },
        include,
        orderBy,
      });
      return rows.map((r) => toOfferSummary(r, org));
    }

    if (scope === 'review') {
      if (!isManager(org)) throw new DomainError('FORBIDDEN', 'Insufficient access level');
      const rows = await this.prisma.offer.findMany({
        where: {
          organizationId: org.orgId,
          kind: 'GIVE_AWAY',
          status: 'OPEN',
          expiresAt: { gt: now },
          shift: { deletedAt: null },
        },
        include,
        orderBy,
      });
      return rows.map((r) => toOfferSummary(r, org));
    }

    // eligible: OPEN offers on shifts the caller does not hold, passing the hard rules now.
    const rows = await this.prisma.offer.findMany({
      where: {
        organizationId: org.orgId,
        status: 'OPEN',
        expiresAt: { gt: now },
        shift: {
          deletedAt: null,
          OR: [{ assignedMembershipId: null }, { assignedMembershipId: { not: org.membershipId } }],
        },
      },
      include,
      orderBy,
    });
    // One loader call (4 queries) per offer: the loader's week window is per target shift.
    // Acceptable for the expected handful (<= ~20) of open offers per org.
    const checks = await Promise.all(
      rows.map(async (row) => {
        const target = EligibilityLoader.toTargetShift(row.shift);
        const loaded = await this.loader.load(this.prisma, org, target, [org.membershipId]);
        const entry = loaded.get(org.membershipId);
        return entry ? checkEligibility(entry.ctx, target).eligible : false;
      }),
    );
    return rows.filter((_, i) => checks[i]).map((r) => toOfferSummary(r, org));
  }

  async detail(org: OrgContext, offerId: string): Promise<OfferDetailDto> {
    const row = await this.findOffer(this.prisma, org, offerId);
    const target = EligibilityLoader.toTargetShift(row.shift);

    if (!isManager(org)) {
      const own = row.acceptances[0];
      if (row.originalOwnerMembershipId !== org.membershipId && !own) throw notFound();
      if (!own) return toOfferDetail(row, org, []);
      const me = await this.prisma.membership.findFirstOrThrow({
        where: { id: org.membershipId, organizationId: org.orgId },
        select: { displayName: true },
      });
      const [ranked] = await this.rank(org, target, [{ ...own, displayName: me.displayName }]);
      // Employees never see scores, only whether they would still pass the rules.
      return toOfferDetail(row, org, [{ ...ranked, score: null }]);
    }

    const all = await this.prisma.acceptance.findMany({
      where: { offerId, organizationId: org.orgId },
      select: {
        id: true,
        membershipId: true,
        status: true,
        createdAt: true,
        membership: { select: { displayName: true } },
      },
    });
    const acceptances = await this.rank(
      org,
      target,
      all.map((a) => ({ ...a, displayName: a.membership.displayName })),
    );
    return toOfferDetail(row, org, acceptances);
  }

  /* ------------------------------------------------------------------ writes */

  async create(org: OrgContext, input: CreateOfferInput): Promise<OfferSummaryDto> {
    if (input.kind === 'OPEN_SHIFT' && !isManager(org)) {
      throw new DomainError('FORBIDDEN', 'Only managers can post open shifts');
    }
    const now = new Date();
    const id = await this.prisma.$transaction(async (tx) => {
      // Lock order trade_requests -> shift. A trade proposed after this lock but before the shift
      // lock is committed by the time we hold the shift, so the count below still sees it.
      await lockActiveTradesOf(tx, org.orgId, [input.shiftId]);
      await lockShift(tx, org.orgId, input.shiftId);
      const shift = await this.shifts.findInOrg(org.orgId, input.shiftId, tx);

      if (input.kind === 'GIVE_AWAY' && shift.assignedMembershipId !== org.membershipId) {
        throw new DomainError('FORBIDDEN', 'You can only give away your own shifts');
      }
      if (input.kind === 'OPEN_SHIFT' && shift.assignedMembershipId !== null) {
        throw new DomainError('INVALID_TRANSITION', 'Only unassigned shifts can be posted');
      }
      const expiresAt = new Date(shift.startAt.getTime() - org.leadTimeMin * 60_000);
      if (now >= expiresAt) throw expired();
      // Fast path; the partial unique index offers_one_open_per_shift is the real guard.
      if ((shift.offers?.length ?? 0) > 0) {
        throw new DomainError('OFFER_ALREADY_OPEN', 'This shift already has an open offer');
      }
      // A shift in an active direct trade cannot also be given away or posted (either side).
      if ((await activeTradeIdsOf(tx, org.orgId, [shift.id])).length > 0) {
        throw new DomainError('TRADE_CONFLICT', 'This shift is part of an open trade request');
      }

      const offer = await tx.offer.create({
        data: {
          organizationId: org.orgId,
          shiftId: shift.id,
          kind: input.kind,
          status: OFFER_INITIAL_STATUS,
          originalOwnerMembershipId: input.kind === 'GIVE_AWAY' ? org.membershipId : null,
          createdByMembershipId: org.membershipId,
          expiresAt,
        },
      });
      await this.audit.record(tx, {
        orgId: org.orgId,
        actorMembershipId: org.membershipId,
        action: 'offer.created',
        entityType: 'offer',
        entityId: offer.id,
        after: offerAudit(offer),
      });
      await this.notifyCreated(tx, org, offer, shift);
      return offer.id;
    });
    return toOfferSummary(await this.findOffer(this.prisma, org, id), org);
  }

  /** Accept a give-away. `created` tells the controller 201 vs 200. */
  async accept(
    org: OrgContext,
    offerId: string,
  ): Promise<{ acceptance: AcceptanceDto; created: boolean }> {
    const now = new Date();
    if (await this.expireIfDue(org.orgId, offerId, now)) throw expired();

    return this.prisma.$transaction(async (tx) => {
      const offer = await this.lockOpenOffer(tx, org.orgId, offerId, now);
      if (offer.kind !== 'GIVE_AWAY') {
        throw new DomainError('INVALID_TRANSITION', 'Open shifts are claimed, not accepted');
      }
      const shift = await this.lockAndCheckCandidate(tx, org, offer.shiftId);

      const existing = await tx.acceptance.findUnique({
        where: { offerId_membershipId: { offerId, membershipId: org.membershipId } },
      });
      if (existing?.status === 'PENDING') {
        return { acceptance: toAcceptanceDto(existing), created: false };
      }
      if (existing) {
        assertAcceptanceTransition(existing.status, 'PENDING');
        const updated = await tx.acceptance.update({
          where: { id: existing.id },
          data: { status: 'PENDING', invalidatedReason: Prisma.DbNull },
        });
        await this.audit.record(tx, {
          orgId: org.orgId,
          actorMembershipId: org.membershipId,
          action: 'acceptance.reactivated',
          entityType: 'acceptance',
          entityId: existing.id,
          before: { offerId, status: existing.status },
          after: { offerId, status: updated.status },
        });
        await this.notifyAcceptance(tx, org, offer, shift);
        return { acceptance: toAcceptanceDto(updated), created: false };
      }
      const created = await tx.acceptance.create({
        data: {
          organizationId: org.orgId,
          offerId,
          membershipId: org.membershipId,
          status: ACCEPTANCE_INITIAL_STATUS.GIVE_AWAY,
        },
      });
      await this.audit.record(tx, {
        orgId: org.orgId,
        actorMembershipId: org.membershipId,
        action: 'acceptance.created',
        entityType: 'acceptance',
        entityId: created.id,
        after: { offerId, membershipId: org.membershipId, status: created.status },
      });
      await this.notifyAcceptance(tx, org, offer, shift);
      return { acceptance: toAcceptanceDto(created), created: true };
    });
  }

  async withdraw(org: OrgContext, offerId: string): Promise<void> {
    const now = new Date();
    if (await this.expireIfDue(org.orgId, offerId, now)) throw expired();

    await this.prisma.$transaction(async (tx) => {
      await this.lockOpenOffer(tx, org.orgId, offerId, now);
      const acceptance = await tx.acceptance.findUnique({
        where: { offerId_membershipId: { offerId, membershipId: org.membershipId } },
      });
      if (!acceptance) throw notFound();
      assertAcceptanceTransition(acceptance.status, 'WITHDRAWN');
      await tx.acceptance.update({ where: { id: acceptance.id }, data: { status: 'WITHDRAWN' } });
      await this.audit.record(tx, {
        orgId: org.orgId,
        actorMembershipId: org.membershipId,
        action: 'acceptance.withdrawn',
        entityType: 'acceptance',
        entityId: acceptance.id,
        before: { offerId, status: acceptance.status },
        after: { offerId, status: 'WITHDRAWN' },
      });
    });
  }

  /** First eligible claim wins (SDD §25): the offer row lock serializes claimants. */
  async claim(org: OrgContext, offerId: string): Promise<OfferSummaryDto> {
    const now = new Date();
    if (await this.expireIfDue(org.orgId, offerId, now)) throw expired();

    await this.prisma.$transaction(async (tx) => {
      await lockOffer(tx, org.orgId, offerId);
      const offer = await tx.offer.findUniqueOrThrow({ where: { id: offerId } });
      if (offer.kind !== 'OPEN_SHIFT') {
        throw new DomainError('INVALID_TRANSITION', 'Give-aways are accepted, not claimed');
      }
      if (offer.status === 'FILLED') {
        throw new DomainError('OFFER_ALREADY_FILLED', 'This shift has already been taken');
      }
      assertStillOpen(offer, now);

      const shift = await this.lockAndCheckCandidate(tx, org, offer.shiftId);
      if (shift.assignedMembershipId !== null) {
        throw new DomainError('OFFER_ALREADY_FILLED', 'This shift has already been taken');
      }

      assertOfferTransition(offer.kind, offer.status, 'FILLED');
      const { count } = await tx.shift.updateMany({
        where: { id: shift.id, organizationId: org.orgId, version: shift.version },
        data: { assignedMembershipId: org.membershipId, version: { increment: 1 } },
      });
      if (count === 0) {
        // Unreachable while the shift row is locked; keep the write conditional anyway.
        throw new DomainError('VERSION_CONFLICT', 'The shift was changed by someone else');
      }
      const acceptance = await tx.acceptance.create({
        data: {
          organizationId: org.orgId,
          offerId,
          membershipId: org.membershipId,
          status: ACCEPTANCE_INITIAL_STATUS.OPEN_SHIFT,
        },
      });
      const after = await tx.offer.update({
        where: { id: offerId },
        data: {
          status: 'FILLED',
          selectedAcceptanceId: acceptance.id,
          resolvedByMembershipId: org.membershipId,
          resolvedAt: now,
          version: { increment: 1 },
        },
      });
      await this.audit.record(tx, {
        orgId: org.orgId,
        actorMembershipId: org.membershipId,
        action: 'offer.filled',
        entityType: 'offer',
        entityId: offerId,
        before: { ...offerAudit(offer), assignedMembershipId: null },
        after: { ...offerAudit(after), assignedMembershipId: org.membershipId },
        metadata: { acceptanceId: acceptance.id, acceptanceStatus: acceptance.status },
      });
      // The claimant is the actor and never notified themselves: managers only.
      await this.notifications.notifyGroups(
        tx,
        org.orgId,
        [{ role: 'manager', ids: await this.notifications.managerIds(tx, org.orgId) }],
        'OPEN_SHIFT_FILLED',
        offerPayload(offer, shift),
        org.membershipId,
      );
    });
    return toOfferSummary(await this.findOffer(this.prisma, org, offerId), org);
  }

  async cancel(org: OrgContext, offerId: string, version: number): Promise<OfferSummaryDto> {
    const now = new Date();
    if (await this.expireIfDue(org.orgId, offerId, now)) throw expired();

    await this.prisma.$transaction(async (tx) => {
      await lockOffer(tx, org.orgId, offerId);
      const offer = await tx.offer.findUniqueOrThrow({ where: { id: offerId } });

      const isOwner =
        offer.kind === 'GIVE_AWAY' && offer.originalOwnerMembershipId === org.membershipId;
      if (!isOwner && !isManager(org)) {
        // Same visibility as the detail view: uninvolved employees cannot see the offer at all.
        const involved =
          offer.originalOwnerMembershipId === org.membershipId ||
          (await tx.acceptance.count({ where: { offerId, membershipId: org.membershipId } })) > 0;
        if (!involved) throw notFound();
        throw new DomainError('FORBIDDEN', 'You cannot cancel this offer');
      }
      if (offer.status === 'EXPIRED') throw expired();
      assertVersion(offer.version, version);
      assertOfferTransition(offer.kind, offer.status, 'CANCELLED');
      if (now >= offer.expiresAt) throw expired();

      const after = await tx.offer.update({
        where: { id: offerId },
        data: {
          status: 'CANCELLED',
          cancelReason: isOwner ? 'WITHDRAWN' : 'MANAGER',
          resolvedByMembershipId: org.membershipId,
          resolvedAt: now,
          version: { increment: 1 },
        },
      });
      const notSelected = await closePending(tx, offerId);
      await this.audit.record(tx, {
        orgId: org.orgId,
        actorMembershipId: org.membershipId,
        action: 'offer.cancelled',
        entityType: 'offer',
        entityId: offerId,
        before: offerAudit(offer),
        after: offerAudit(after),
        metadata: { notSelectedAcceptanceIds: notSelected },
      });
    });
    return toOfferSummary(await this.findOffer(this.prisma, org, offerId), org);
  }

  /**
   * Manager approves one PENDING candidate of a give-away (SDD §17, §25). Lock order
   * offer -> shift -> candidate membership. A failed re-check INVALIDATES the acceptance and
   * that change commits; the 422 is thrown only after the transaction.
   */
  async approve(
    org: OrgContext,
    offerId: string,
    input: ApproveOfferInput,
  ): Promise<OfferDetailDto> {
    const now = new Date();
    if (await this.expireIfDue(org.orgId, offerId, now)) throw expired();

    const outcome = await this.prisma.$transaction(async (tx) => {
      const offer = await this.lockOpenOffer(tx, org.orgId, offerId, now);
      if (offer.kind !== 'GIVE_AWAY') {
        throw new DomainError('INVALID_TRANSITION', 'Open shifts are claimed, not approved');
      }
      assertVersion(offer.version, input.version);

      await lockShift(tx, org.orgId, offer.shiftId);
      const shift = await this.shifts.findInOrg(org.orgId, offer.shiftId, tx);
      // Acceptance rows only change under the offer lock we hold, so this read is stable.
      const acceptance = await tx.acceptance.findFirst({
        where: { id: input.acceptanceId, organizationId: org.orgId },
      });
      if (!acceptance) throw notFound();
      await lockMembership(tx, org.orgId, acceptance.membershipId);
      if (acceptance.offerId !== offerId || acceptance.status !== 'PENDING') {
        throw new DomainError('INVALID_TRANSITION', 'This acceptance cannot be approved');
      }

      const selfApproved = offer.originalOwnerMembershipId === org.membershipId;
      if (selfApproved) {
        await assertSelfApprovalAllowed(
          tx,
          org.orgId,
          'Another manager has to approve your own shift',
        );
      }

      // The shift is still the owner's, so IS_OWNER only fires for the owner, not the candidate.
      const target = EligibilityLoader.toTargetShift(shift);
      const loaded = await this.loader.load(tx, org, target, [acceptance.membershipId]);
      const entry = loaded.get(acceptance.membershipId);
      const recheck = entry
        ? checkEligibility(entry.ctx, target)
        : { eligible: false, failedRules: ['NOT_ACTIVE' as const] };
      if (!recheck.eligible) {
        const failedRules = [...recheck.failedRules];
        assertAcceptanceTransition(acceptance.status, 'INVALIDATED');
        await tx.acceptance.update({
          where: { id: acceptance.id },
          data: {
            status: 'INVALIDATED',
            invalidatedReason: { code: 'RECHECK_FAILED', failedRules },
          },
        });
        await this.audit.record(tx, {
          orgId: org.orgId,
          actorMembershipId: org.membershipId,
          action: 'acceptance.invalidated',
          entityType: 'acceptance',
          entityId: acceptance.id,
          before: { offerId, status: acceptance.status },
          after: { offerId, status: 'INVALIDATED' },
          metadata: { code: 'RECHECK_FAILED', failedRules },
        });
        await this.notifications.notify(
          tx,
          org.orgId,
          [acceptance.membershipId],
          'ACCEPTANCE_INVALIDATED',
          { ...offerPayload(offer, shift, 'candidate'), reason: 'RECHECK_FAILED' },
          org.membershipId,
        );
        return { ok: false as const, failedRules };
      }

      assertOfferTransition(offer.kind, offer.status, 'APPROVED');
      assertAcceptanceTransition(acceptance.status, 'SELECTED');
      const { count } = await tx.shift.updateMany({
        where: { id: shift.id, organizationId: org.orgId, version: shift.version },
        data: { assignedMembershipId: acceptance.membershipId, version: { increment: 1 } },
      });
      if (count === 0) {
        // Unreachable while the shift row is locked; keep the write conditional anyway.
        throw new DomainError('VERSION_CONFLICT', 'The shift was changed by someone else');
      }
      await tx.acceptance.update({ where: { id: acceptance.id }, data: { status: 'SELECTED' } });
      const after = await tx.offer.update({
        where: { id: offerId },
        data: {
          status: 'APPROVED',
          selectedAcceptanceId: acceptance.id,
          resolvedByMembershipId: org.membershipId,
          resolvedAt: now,
          version: { increment: 1 },
        },
      });
      const notSelectedRows = await closePendingRows(tx, offerId);
      const notSelected = notSelectedRows.map((a) => a.id);
      await this.audit.record(tx, {
        orgId: org.orgId,
        actorMembershipId: org.membershipId,
        action: 'offer.approved',
        entityType: 'offer',
        entityId: offerId,
        before: { ...offerAudit(offer), assignedMembershipId: shift.assignedMembershipId },
        after: { ...offerAudit(after), assignedMembershipId: acceptance.membershipId },
        metadata: {
          acceptanceId: acceptance.id,
          notSelectedAcceptanceIds: notSelected,
          selfApproved,
        },
      });
      await this.notifications.notifyGroups(
        tx,
        org.orgId,
        [
          { role: 'selected', ids: [acceptance.membershipId] },
          { role: 'owner', ids: owners(offer) },
          { role: 'notSelected', ids: notSelectedRows.map((a) => a.membershipId) },
        ],
        'OFFER_APPROVED',
        { ...offerPayload(offer, shift), selectedMembershipId: acceptance.membershipId },
        org.membershipId,
      );
      return { ok: true as const };
    });

    if (!outcome.ok) {
      throw new DomainError('INELIGIBLE', 'The candidate can no longer take this shift', {
        failedRules: outcome.failedRules,
      });
    }
    return this.detail(org, offerId);
  }

  /** Manager rejects a give-away: the owner keeps the shift, PENDING -> NOT_SELECTED. */
  async reject(org: OrgContext, offerId: string, version: number): Promise<OfferSummaryDto> {
    const now = new Date();
    if (await this.expireIfDue(org.orgId, offerId, now)) throw expired();

    await this.prisma.$transaction(async (tx) => {
      const offer = await this.lockOpenOffer(tx, org.orgId, offerId, now);
      if (offer.kind !== 'GIVE_AWAY') {
        throw new DomainError('INVALID_TRANSITION', 'Open shifts cannot be rejected');
      }
      assertVersion(offer.version, version);
      assertOfferTransition(offer.kind, offer.status, 'REJECTED');
      const after = await tx.offer.update({
        where: { id: offerId },
        data: {
          status: 'REJECTED',
          resolvedByMembershipId: org.membershipId,
          resolvedAt: now,
          version: { increment: 1 },
        },
      });
      const notSelectedRows = await closePendingRows(tx, offerId);
      const notSelected = notSelectedRows.map((a) => a.id);
      await this.audit.record(tx, {
        orgId: org.orgId,
        actorMembershipId: org.membershipId,
        action: 'offer.rejected',
        entityType: 'offer',
        entityId: offerId,
        before: offerAudit(offer),
        after: offerAudit(after),
        metadata: { notSelectedAcceptanceIds: notSelected },
      });
      const shift = await this.shiftTimes(tx, offer.shiftId);
      await this.notifications.notifyGroups(
        tx,
        org.orgId,
        [
          { role: 'owner', ids: owners(offer) },
          { role: 'candidate', ids: notSelectedRows.map((a) => a.membershipId) },
        ],
        'OFFER_REJECTED',
        offerPayload(offer, shift),
        org.membershipId,
      );
    });
    return toOfferSummary(await this.findOffer(this.prisma, org, offerId), org);
  }

  /* ------------------------------------------------------------------ helpers */

  private async shiftTimes(tx: Tx, shiftId: string) {
    return tx.shift.findUniqueOrThrow({
      where: { id: shiftId },
      select: { startAt: true, endAt: true },
    });
  }

  /**
   * OFFER_CREATED: eligible members (role eligible) + managers for give-aways (role manager).
   * Public so member deactivation notifies reposted open shifts exactly like a manual post.
   */
  async notifyCreated(
    tx: Tx,
    org: OrgContext,
    offer: {
      id: string;
      kind: 'GIVE_AWAY' | 'OPEN_SHIFT';
      shiftId: string;
      originalOwnerMembershipId?: string | null;
    },
    shift: Parameters<typeof EligibilityLoader.toTargetShift>[0],
  ): Promise<void> {
    const target = EligibilityLoader.toTargetShift(shift);
    const loaded = await this.loader.load(tx, org, target);
    const eligible = [...loaded]
      .filter(([, entry]) => checkEligibility(entry.ctx, target).eligible)
      .map(([id]) => id);
    const managers =
      offer.kind === 'GIVE_AWAY' ? await this.notifications.managerIds(tx, org.orgId) : [];
    await this.notifications.notifyGroups(
      tx,
      org.orgId,
      [
        { role: 'eligible', ids: eligible },
        { role: 'manager', ids: managers },
      ],
      'OFFER_CREATED',
      offerPayload(offer, shift),
      org.membershipId,
    );
  }

  /** ACCEPTANCE_RECEIVED: the original owner and the managers (the accepting member is the actor). */
  private async notifyAcceptance(
    tx: Tx,
    org: OrgContext,
    offer: {
      id: string;
      kind: 'GIVE_AWAY' | 'OPEN_SHIFT';
      shiftId: string;
      originalOwnerMembershipId: string | null;
    },
    shift: { startAt: Date; endAt: Date },
  ): Promise<void> {
    await this.notifications.notifyGroups(
      tx,
      org.orgId,
      [
        { role: 'owner', ids: owners(offer) },
        { role: 'manager', ids: await this.notifications.managerIds(tx, org.orgId) },
      ],
      'ACCEPTANCE_RECEIVED',
      offerPayload(offer, shift),
      org.membershipId,
    );
  }

  /** OFFER_EXPIRED (system actor): owner + managers. `managersByOrg` caches the sweep's lookups. */
  private async notifyExpired(
    tx: Tx,
    orgId: string,
    offer: {
      id: string;
      kind: 'GIVE_AWAY' | 'OPEN_SHIFT';
      shiftId: string;
      originalOwnerMembershipId: string | null;
    },
    managersByOrg?: Map<string, string[]>,
  ): Promise<void> {
    let managers = managersByOrg?.get(orgId);
    if (!managers) {
      managers = await this.notifications.managerIds(tx, orgId);
      managersByOrg?.set(orgId, managers);
    }
    await this.notifications.notifyGroups(
      tx,
      orgId,
      [
        { role: 'owner', ids: owners(offer) },
        { role: 'manager', ids: managers },
      ],
      'OFFER_EXPIRED',
      offerPayload(offer, await this.shiftTimes(tx, offer.shiftId)),
      null,
    );
  }

  private async findOffer(db: Tx | PrismaService, org: OrgContext, offerId: string) {
    const row = await db.offer.findFirst({
      where: { id: offerId, organizationId: org.orgId },
      include: offerInclude(org.membershipId),
    });
    if (!row) throw notFound();
    return row as OfferRow;
  }

  /** Lock the offer and require it to still be OPEN and not due (re-checked under the lock). */
  private async lockOpenOffer(tx: Tx, orgId: string, offerId: string, now: Date) {
    await lockOffer(tx, orgId, offerId);
    const offer = await tx.offer.findUniqueOrThrow({ where: { id: offerId } });
    assertStillOpen(offer, now);
    return offer;
  }

  /**
   * Lock shift -> caller membership (after the offer lock), then run the hard rules for the
   * caller against the shift as it is now. Throws 422 INELIGIBLE with failedRules.
   */
  private async lockAndCheckCandidate(tx: Tx, org: OrgContext, shiftId: string) {
    await lockShift(tx, org.orgId, shiftId);
    const shift = await this.shifts.findInOrg(org.orgId, shiftId, tx);
    await lockMembership(tx, org.orgId, org.membershipId);
    const target = EligibilityLoader.toTargetShift(shift);
    const loaded = await this.loader.load(tx, org, target, [org.membershipId]);
    const entry = loaded.get(org.membershipId);
    const result = entry
      ? checkEligibility(entry.ctx, target)
      : { eligible: false, failedRules: ['NOT_ACTIVE' as const] };
    if (!result.eligible) {
      throw new DomainError('INELIGIBLE', 'You cannot take this shift', {
        failedRules: result.failedRules,
      });
    }
    return shift;
  }

  /** Live re-check for every acceptance (one loader call); only PENDING ones are scored. */
  private async rank(
    org: OrgContext,
    target: TargetShift,
    acceptances: {
      id: string;
      membershipId: string;
      displayName: string;
      status: RankedAcceptanceDto['status'];
      createdAt: Date;
    }[],
  ): Promise<RankedAcceptanceDto[]> {
    if (acceptances.length === 0) return [];
    const loaded = await this.loader.load(
      this.prisma,
      org,
      target,
      acceptances.map((a) => a.membershipId),
    );
    const shiftMin = durationMin(target);
    const items = acceptances.map((a) => {
      const entry = loaded.get(a.membershipId);
      const recheck = entry
        ? checkEligibility(entry.ctx, target)
        : { eligible: false, failedRules: ['NOT_ACTIVE' as const] };
      const score: ScoreResult | null =
        entry && recheck.eligible && a.status === 'PENDING'
          ? scoreCandidate({
              preference: entry.preference,
              weeklyMinutesAfter: entry.weeklyMinutes + shiftMin,
              weeklyLimitMin:
                entry.ctx.candidate.weeklyLimitMin ?? org.policy.defaultWeeklyLimitMin,
              swapsLast30Days: entry.swapsLast30Days,
            })
          : null;
      return { ...a, score, recheck };
    });
    // PENDING candidates first (ranked by score); the rest (unscored) after them, oldest first.
    const pending = rankByScore(items.filter((a) => a.status === 'PENDING'));
    const rest = rankByScore(items.filter((a) => a.status !== 'PENDING'));
    return [...pending, ...rest].map((a) => ({
      id: a.id,
      membershipId: a.membershipId,
      displayName: a.displayName,
      status: a.status,
      createdAt: a.createdAt.toISOString(),
      score: a.score,
      recheck: { eligible: a.recheck.eligible, failedRules: [...a.recheck.failedRules] },
    }));
  }
}
