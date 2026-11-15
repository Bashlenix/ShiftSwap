import {
  TRADE_RESOLUTION_REASONS,
  type TradeDto,
  type TradeOptionDto,
  type TradeResolutionReason,
  type TradeShiftDto,
} from '@shiftswap/shared';
import type { Prisma, TradeRequest } from '../generated/prisma/client';
import type { TradeOptionCandidate } from '../matching/trade-options';
import type { TradeScore } from '../matching/trade-score';

/** Both shifts with their required skills (the only shift fields a trade shows). */
export const tradeInclude = {
  initiatorShift: { include: { skills: { select: { skillId: true } } } },
  counterpartyShift: { include: { skills: { select: { skillId: true } } } },
} satisfies Prisma.TradeRequestInclude;

export type TradeRow = Prisma.TradeRequestGetPayload<{ include: typeof tradeInclude }>;

/** Display names of the two parties, resolved by the caller (current names, org-scoped). */
export interface TradeNames {
  initiator: string;
  counterparty: string;
}

function toResolutionReason(value: string | null): TradeResolutionReason | null {
  if (value === null) return null;
  if ((TRADE_RESOLUTION_REASONS as readonly string[]).includes(value)) {
    return value as TradeResolutionReason;
  }
  throw new Error(`Unknown trade resolution reason: ${value}`);
}

function toTradeShift(s: TradeRow['initiatorShift']): TradeShiftDto {
  return {
    id: s.id,
    startAt: s.startAt.toISOString(),
    endAt: s.endAt.toISOString(),
    requiredSkillIds: s.skills.map((k) => k.skillId).sort(),
    location: s.location,
  };
}

export function toTradeDto(row: TradeRow, names: TradeNames): TradeDto {
  return {
    id: row.id,
    status: row.status,
    version: row.version,
    expiresAt: row.expiresAt.toISOString(),
    initiatorMembershipId: row.initiatorMembershipId,
    initiatorName: names.initiator,
    counterpartyMembershipId: row.counterpartyMembershipId,
    counterpartyName: names.counterparty,
    initiatorShift: toTradeShift(row.initiatorShift),
    counterpartyShift: toTradeShift(row.counterpartyShift),
    initiatorConsentedAt: row.initiatorConsentedAt.toISOString(),
    counterpartyConsentedAt: row.counterpartyConsentedAt?.toISOString() ?? null,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolutionReason: toResolutionReason(row.resolutionReason),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Audit snapshot of a trade: IDs, status, version and times only; no names. */
export function tradeSnapshot(row: TradeRequest) {
  return {
    status: row.status,
    version: row.version,
    initiatorMembershipId: row.initiatorMembershipId,
    counterpartyMembershipId: row.counterpartyMembershipId,
    initiatorShiftId: row.initiatorShiftId,
    counterpartyShiftId: row.counterpartyShiftId,
    initiatorShiftVersion: row.initiatorShiftVersion,
    counterpartyShiftVersion: row.counterpartyShiftVersion,
    expiresAt: row.expiresAt.toISOString(),
    initiatorConsentedAt: row.initiatorConsentedAt.toISOString(),
    counterpartyConsentedAt: row.counterpartyConsentedAt?.toISOString() ?? null,
    resolvedByMembershipId: row.resolvedByMembershipId,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolutionReason: row.resolutionReason,
  };
}

/** A trade with both shifts and the parties' current display names (for the DTO). */
export const withNames = {
  ...tradeInclude,
  initiator: { select: { displayName: true } },
  counterparty: { select: { displayName: true } },
} satisfies Prisma.TradeRequestInclude;
export type TradeWithNames = Prisma.TradeRequestGetPayload<{ include: typeof withNames }>;

export const toDto = (row: TradeWithNames): TradeDto =>
  toTradeDto(row, {
    initiator: row.initiator.displayName,
    counterparty: row.counterparty.displayName,
  });

/** A shift with its required skills (what the eligibility recheck needs). */
export const shiftWithSkills = {
  skills: { select: { skillId: true } },
} satisfies Prisma.ShiftInclude;
export type ShiftWithSkills = Prisma.ShiftGetPayload<{ include: typeof shiftWithSkills }>;

/** One ranked suggestion: shift times, skills, location, owner name, match type, reasons. Never the score total or breakdown. */
export function toTradeOptionDto(
  candidate: TradeOptionCandidate,
  score: TradeScore,
): TradeOptionDto {
  const s = candidate.shift;
  return {
    shift: {
      id: s.id,
      startAt: s.startAt.toISOString(),
      endAt: s.endAt.toISOString(),
      requiredSkillIds: [...s.requiredSkillIds].sort(),
      location: s.location,
    },
    ownerMembershipId: candidate.ownerMembershipId,
    ownerName: candidate.ownerName,
    matchType: score.matchType,
    reasons: score.reasons,
    durationDeltaMin: score.durationDeltaMin,
  };
}
