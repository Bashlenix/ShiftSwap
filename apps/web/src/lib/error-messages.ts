import { RULE_LABELS, type RuleCode, type ValidationIssue } from '@shiftswap/shared';
import { ApiError } from './api';

const GENERIC = 'Something went wrong. Please try again.';

/** Why the reader themselves cannot take a shift, as a sentence instead of a rule label. */
const OWN_RULE_SENTENCES: Record<RuleCode, string> = {
  NOT_ACTIVE: 'Your membership is not active.',
  IS_OWNER: 'This shift is already yours.',
  MISSING_SKILL: 'You need a qualification required for this shift.',
  OVERLAP: 'You already have a shift at that time.',
  UNAVAILABLE: 'You marked yourself as unavailable at that time.',
  MIN_REST: 'It would leave too little rest between your shifts.',
  DAILY_LIMIT: 'It would put you over the daily hour limit.',
  WEEKLY_LIMIT: 'It would put you over the weekly hour limit.',
};

/**
 * `candidate` is set where a manager reads the error about someone else (approving a
 * colleague), so INELIGIBLE names them instead of saying "You". `context` words
 * INVALID_TRANSITION for the Members screen / assigning a shift / a trade (default and `offer`:
 * the offer copy), and TRADE_CONFLICT for an offer write (the shift is held by an exchange).
 * `trade-options` is the exchange suggestions list: nothing was sent, so TRADE_CONFLICT and
 * TRADE_EXPIRED describe the shift, not a failed write.
 * `parties` names both people of a trade so a manager sees whose rules failed.
 */
export interface ErrorMessageOptions {
  candidate?: string;
  context?: 'member' | 'shift-assign' | 'trade' | 'offer' | 'trade-options';
  parties?: { initiator: string; counterparty: string };
}

/** Rule codes as plain English, comma-joined: `Overlaps another shift, Over the daily hour limit`. */
export function ruleLabels(rules: readonly RuleCode[]): string {
  return rules.map((r) => RULE_LABELS[r] ?? r).join(', ');
}

export function errorMessage(err: unknown, opts: ErrorMessageOptions = {}): string {
  if (!(err instanceof ApiError)) return GENERIC;
  switch (err.code) {
    case 'INELIGIBLE': {
      const rules = (err.details?.failedRules as RuleCode[] | undefined) ?? [];
      if (opts.candidate)
        return `${opts.candidate} can no longer take this shift: ${ruleLabels(rules)}`;
      return [
        "You can't take this shift.",
        ...rules.map((r) => OWN_RULE_SENTENCES[r] ?? 'A scheduling rule does not allow it.'),
      ].join(' ');
    }
    case 'OFFER_ALREADY_FILLED':
      return 'Someone else claimed this shift first.';
    case 'OFFER_EXPIRED':
      return 'This offer has expired.';
    case 'SERVICE_UNAVAILABLE':
      return 'The server is busy. Please try again.';
    case 'VERSION_CONFLICT':
      return 'This was changed by someone else. The page has been refreshed.';
    case 'TRADE_CONFLICT':
      if (opts.context === 'trade-options')
        return "This shift is already in a give-away or exchange request, so it can't be exchanged right now.";
      if (opts.context === 'offer')
        return 'This shift is in an exchange request. Withdraw or finish that request first.';
      return 'This exchange changed or is no longer available. The page has been refreshed. Nothing was swapped.';
    case 'TRADE_INELIGIBLE': {
      const base = 'This exchange no longer works with the scheduling rules.';
      const sides = opts.parties
        ? [
            ruleLine(opts.parties.initiator, err.details?.initiator),
            ruleLine(opts.parties.counterparty, err.details?.counterparty),
          ].filter((x) => x !== null)
        : [];
      return [base, ...sides, 'Nothing was swapped.'].join(' ');
    }
    case 'TRADE_EXPIRED':
      if (opts.context === 'trade-options') return 'This shift starts too soon to be exchanged.';
      return 'This exchange request has expired. Nothing was swapped.';
    case 'OFFER_ALREADY_OPEN':
      return 'This shift is already offered to your colleagues.';
    case 'SELF_APPROVAL_FORBIDDEN':
      if (opts.context === 'trade')
        return 'Another manager has to approve an exchange you are part of.';
      return 'Another manager has to approve your own shift.';
    case 'INVALID_TRANSITION':
      if (opts.context === 'member')
        return "This person's status changed. The list has been refreshed.";
      if (opts.context === 'shift-assign') return 'This person is deactivated.';
      if (opts.context === 'trade')
        return 'This exchange was already handled. The page has been refreshed.';
      return 'This offer is no longer open.';
    case 'VALIDATION_FAILED': {
      const issues = err.details?.issues as ValidationIssue[] | undefined;
      return issues?.[0]?.message || 'Please check the form.';
    }
    case 'FORBIDDEN':
      return "You don't have permission to do that.";
    case 'NOT_FOUND':
      return 'This item no longer exists.';
    case 'LAST_ADMIN':
      return 'An organisation needs at least one admin.';
    case 'ALREADY_MEMBER':
      // The server words the deactivated-email case differently; keep that.
      return err.serverMessage || 'This email already belongs to a member.';
    case 'INVITE_INVALID':
      return 'This invite is no longer valid.';
    case 'SKILL_IN_USE': {
      const n = err.details?.shiftCount;
      if (typeof n !== 'number') return 'This skill is still required by upcoming shifts.';
      return `This skill is still required by ${n} upcoming ${n === 1 ? 'shift' : 'shifts'}.`;
    }
    case 'EMAIL_MISMATCH':
      return 'This invite is for a different email address.';
    case 'IMPORT_INVALID':
      return 'This file has problems. See the list below.';
    case 'RATE_LIMITED':
      return 'Too many requests. Please wait a moment and try again.';
    default:
      return GENERIC;
  }
}

/** `Ana: Overlaps another shift.` or null when that person broke no rule. */
function ruleLine(name: string, rules: unknown): string | null {
  if (!Array.isArray(rules) || rules.length === 0) return null;
  return `${name}: ${ruleLabels(rules as RuleCode[])}.`;
}
