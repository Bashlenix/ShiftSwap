import { z } from 'zod';
import type { RuleCode } from './errors';
import type { Preference } from './preferences';

/**
 * Direct two-person shift trades (ADR-29). A proposes: "I give you my shift X, you give me your
 * shift Y". B accepts or declines; a manager approves or rejects. Assignments only change on
 * approval, both in one transaction.
 */
export const TRADE_STATUSES = [
  'PROPOSED',
  'PENDING_MANAGER_APPROVAL',
  'APPROVED',
  'DECLINED',
  'CANCELLED',
  'REJECTED',
  'EXPIRED',
  'INVALIDATED',
] as const;
export type TradeStatus = (typeof TRADE_STATUSES)[number];

/** Statuses in which a trade still holds its two shifts. */
export const ACTIVE_TRADE_STATUSES = ['PROPOSED', 'PENDING_MANAGER_APPROVAL'] as const;

/** Why a trade ended without a swap; a code, never free text. */
export const TRADE_RESOLUTION_REASONS = [
  'DECLINED',
  'WITHDRAWN',
  'REJECTED',
  'EXPIRED',
  'SHIFT_CHANGED',
  'SHIFT_DELETED',
  'MEMBER_DEACTIVATED',
  'RECHECK_FAILED',
] as const;
export type TradeResolutionReason = (typeof TRADE_RESOLUTION_REASONS)[number];

export const proposeTradeSchema = z.object({
  /** The caller's own shift, which they give away. */
  myShiftId: z.uuid(),
  /** The colleague's shift, which the caller takes. */
  theirShiftId: z.uuid(),
});
export type ProposeTradeInput = z.infer<typeof proposeTradeSchema>;

export const tradeVersionSchema = z.object({ version: z.number().int().min(1) });
export type TradeVersionInput = z.infer<typeof tradeVersionSchema>;

/** A shift as a trade shows it: no notes, no offer state. */
export interface TradeShiftDto {
  id: string;
  startAt: string;
  endAt: string;
  requiredSkillIds: string[];
  location: string | null;
}

export interface TradeSideCheck {
  eligible: boolean;
  /** Rules the person would break after the swap (their final schedule). */
  failedRules: RuleCode[];
}

export interface TradeDto {
  id: string;
  status: TradeStatus;
  version: number;
  expiresAt: string;
  initiatorMembershipId: string;
  initiatorName: string;
  counterpartyMembershipId: string;
  counterpartyName: string;
  /** The shift the initiator gives (and the counterparty receives). */
  initiatorShift: TradeShiftDto;
  /** The shift the counterparty gives (and the initiator receives). */
  counterpartyShift: TradeShiftDto;
  initiatorConsentedAt: string;
  counterpartyConsentedAt: string | null;
  resolvedAt: string | null;
  resolutionReason: TradeResolutionReason | null;
  createdAt: string;
}

/** Result of checking both final schedules of a trade. */
export interface TradeCheck {
  initiator: TradeSideCheck;
  counterparty: TradeSideCheck;
  ready: boolean;
}

/** Manager view: a live recheck of both final schedules. */
export interface TradeReviewDto extends TradeDto {
  recheck: TradeCheck;
}

/** Why a suggested exchange fits; codes the UI turns into text. Never pay or tips. */
export interface TradeOptionReasons {
  /** Incoming minus outgoing scheduled minutes, from the caller's side. 0 = same hours. */
  hoursDeltaMin: number;
  /** The caller's own availability preference for the shift they would receive. */
  myPreference: Preference;
  sameDay: boolean;
}

export interface TradeOptionDto {
  shift: TradeShiftDto;
  ownerMembershipId: string;
  ownerName: string;
  reasons: TradeOptionReasons;
}

/** Plain-English labels for a reason set, best first. */
export function tradeReasonLabels(r: TradeOptionReasons): string[] {
  const out: string[] = [];
  if (r.hoursDeltaMin === 0) out.push('Same scheduled hours');
  else {
    const h = Math.abs(r.hoursDeltaMin) / 60;
    const n = Number.isInteger(h) ? `${h}` : h.toFixed(1);
    out.push(r.hoursDeltaMin > 0 ? `${n} h more for you` : `${n} h fewer for you`);
  }
  if (r.sameDay) out.push('Same day');
  if (r.myPreference === 'PREFERRED') out.push('Fits your preferred times');
  if (r.myPreference === 'AVOID') out.push('In a time you prefer to avoid');
  return out;
}
