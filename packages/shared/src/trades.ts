import { z } from 'zod';
import type { RuleCode } from './errors';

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

export const TRADE_MATCH_TYPES = ['MUTUAL_INTEREST', 'POTENTIAL'] as const;
export type TradeMatchType = (typeof TRADE_MATCH_TYPES)[number];

export const MATCH_TYPE_LABELS: Record<TradeMatchType, string> = {
  MUTUAL_INTEREST: 'Mutually interested match',
  POTENTIAL: 'Potential match',
};

/** Why a suggested exchange fits, in display order. Never pay or tips. */
export const TRADE_REASON_CODES = [
  'COWORKER_INTERESTED', // owner opted this shift in
  'PREFERRED_TIME', // caller's preference for the incoming shift is PREFERRED
  'BETTER_FIT', // incoming ranks above the caller's outgoing shift, and is not PREFERRED
  'SAME_DURATION', // durationDeltaMin === 0
  'SAME_DAY',
  'SCHEDULES_COMPATIBLE', // always present: both final schedules passed the rules
  'AVOID_TIME', // caller's preference for the incoming shift is AVOID
] as const;
export type TradeReasonCode = (typeof TRADE_REASON_CODES)[number];

export interface TradeOptionDto {
  shift: TradeShiftDto;
  ownerMembershipId: string;
  ownerName: string;
  matchType: TradeMatchType;
  /** In TRADE_REASON_CODES order. Only about the caller and the two shifts, never the coworker's preferences. */
  reasons: TradeReasonCode[];
  /** Incoming minus outgoing scheduled minutes. Scheduled time only; breaks and pay are not modelled. */
  durationDeltaMin: number;
}

const REASON_LABELS: Record<Exclude<TradeReasonCode, 'SAME_DURATION'>, string> = {
  COWORKER_INTERESTED: 'Coworker has expressed interest in exchanging',
  PREFERRED_TIME: 'Matches your preferred hours',
  BETTER_FIT: 'Fits your preferences better than your current shift',
  SAME_DAY: 'Same day',
  SCHEDULES_COMPATIBLE: 'Both schedules are compatible',
  AVOID_TIME: 'In a time you prefer to avoid',
};

/** Plain-English labels in code order; the duration line sits where SAME_DURATION would. */
export function tradeReasonLabels(
  o: Pick<TradeOptionDto, 'reasons' | 'durationDeltaMin'>,
): string[] {
  const out: string[] = [];
  for (const code of TRADE_REASON_CODES) {
    if (code === 'SAME_DURATION') {
      if (o.durationDeltaMin === 0) {
        out.push('Same scheduled duration');
      } else {
        const abs = Math.round(Math.abs(o.durationDeltaMin));
        const h = Math.floor(abs / 60);
        const m = abs % 60;
        const span = [h > 0 ? `${h} h` : '', m > 0 ? `${m} min` : ''].filter(Boolean).join(' ');
        out.push(
          o.durationDeltaMin > 0
            ? `${span} longer than your shift`
            : `${span} shorter than your shift`,
        );
      }
    } else if (o.reasons.includes(code)) out.push(REASON_LABELS[code]);
  }
  return out;
}
