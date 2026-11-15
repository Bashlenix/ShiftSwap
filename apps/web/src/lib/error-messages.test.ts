import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { errorMessage, ruleLabels } from './error-messages';

describe('errorMessage', () => {
  it('lists failed rules for INELIGIBLE', () => {
    const err = new ApiError(422, {
      error: {
        code: 'INELIGIBLE',
        message: 'x',
        details: { failedRules: ['OVERLAP', 'MISSING_SKILL'] },
      },
    });
    expect(errorMessage(err)).toBe(
      "You can't take this shift. You already have a shift at that time. You need a qualification required for this shift.",
    );
  });

  it.each([
    ['TRADE_CONFLICT', /changed or is no longer available/],
    ['TRADE_INELIGIBLE', /no longer works/],
    ['TRADE_EXPIRED', /has expired/],
  ] as const)('maps %s to trade copy', (code, re) => {
    expect(errorMessage(new ApiError(409, { error: { code, message: 'x' } }))).toMatch(re);
  });

  it.each([
    ['OFFER_ALREADY_FILLED', 'Someone else claimed this shift first.'],
    ['OFFER_EXPIRED', 'This offer has expired.'],
    ['VERSION_CONFLICT', 'This was changed by someone else. The page has been refreshed.'],
    ['OFFER_ALREADY_OPEN', 'This shift is already offered to your colleagues.'],
    ['SELF_APPROVAL_FORBIDDEN', 'Another manager has to approve your own shift.'],
    ['INVALID_TRANSITION', 'This offer is no longer open.'],
    ['FORBIDDEN', "You don't have permission to do that."],
    ['NOT_FOUND', 'This item no longer exists.'],
    ['LAST_ADMIN', 'An organisation needs at least one admin.'],
    ['INVITE_INVALID', 'This invite is no longer valid.'],
    ['SKILL_IN_USE', 'This skill is still required by upcoming shifts.'],
    ['EMAIL_MISMATCH', 'This invite is for a different email address.'],
    ['IMPORT_INVALID', 'This file has problems. See the list below.'],
    ['SERVICE_UNAVAILABLE', 'The server is busy. Please try again.'],
    ['RATE_LIMITED', 'Too many requests. Please wait a moment and try again.'],
  ] as const)('maps %s', (code, text) => {
    expect(errorMessage(new ApiError(409, { error: { code, message: 'x' } }))).toBe(text);
  });

  it('uses the first validation issue message for VALIDATION_FAILED', () => {
    const err = new ApiError(400, {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'x',
        details: {
          issues: [
            { path: 'endAt', message: 'A shift can be at most 16 hours' },
            { path: 'notes', message: 'second' },
          ],
        },
      },
    });
    expect(errorMessage(err)).toBe('A shift can be at most 16 hours');
  });

  it('adds the shift count to SKILL_IN_USE when the server gives one', () => {
    const body = (shiftCount: number) =>
      new ApiError(409, { error: { code: 'SKILL_IN_USE', message: 'x', details: { shiftCount } } });
    expect(errorMessage(body(1))).toBe('This skill is still required by 1 upcoming shift.');
    expect(errorMessage(body(3))).toBe('This skill is still required by 3 upcoming shifts.');
  });

  it('falls back to a form hint for VALIDATION_FAILED without issues', () => {
    const err = new ApiError(400, { error: { code: 'VALIDATION_FAILED', message: 'x' } });
    expect(errorMessage(err)).toBe('Please check the form.');
  });

  it('names the candidate for INELIGIBLE when reviewing', () => {
    const err = new ApiError(422, {
      error: { code: 'INELIGIBLE', message: 'x', details: { failedRules: ['OVERLAP'] } },
    });
    expect(errorMessage(err, { candidate: 'Lukas Wolf' })).toBe(
      'Lukas Wolf can no longer take this shift: Overlaps another shift',
    );
  });

  it('falls back for unknown errors', () => {
    expect(errorMessage(new Error('boom'))).toBe('Something went wrong. Please try again.');
    expect(errorMessage(new ApiError(500))).toBe('Something went wrong. Please try again.');
  });

  it('falls back to the fixed text for ALREADY_MEMBER without a server message', () => {
    const err = new ApiError(409, { error: { code: 'ALREADY_MEMBER', message: '' } });
    expect(errorMessage(err)).toBe('This email already belongs to a member.');
  });

  it('prefers the server message for ALREADY_MEMBER', () => {
    const err = new ApiError(409, {
      error: {
        code: 'ALREADY_MEMBER',
        message: 'This person was deactivated. Reactivate them instead.',
      },
    });
    expect(errorMessage(err)).toBe('This person was deactivated. Reactivate them instead.');
  });

  it('words TRADE_CONFLICT on an offer write as a shift held by an exchange', () => {
    const err = new ApiError(409, { error: { code: 'TRADE_CONFLICT', message: 'x' } });
    expect(errorMessage(err, { context: 'offer' })).toBe(
      'This shift is in an exchange request. Withdraw or finish that request first.',
    );
    expect(errorMessage(err, { context: 'trade' })).toMatch(/changed or is no longer available/);
  });

  it('keeps the offer copy for INVALID_TRANSITION in the offer context', () => {
    const err = new ApiError(409, { error: { code: 'INVALID_TRANSITION', message: 'x' } });
    expect(errorMessage(err, { context: 'offer' })).toBe('This offer is no longer open.');
  });

  it('words INVALID_TRANSITION per context', () => {
    const err = new ApiError(409, {
      error: { code: 'INVALID_TRANSITION', message: 'server text' },
    });
    expect(errorMessage(err)).toBe('This offer is no longer open.');
    expect(errorMessage(err, { context: 'member' })).toBe(
      "This person's status changed. The list has been refreshed.",
    );
    expect(errorMessage(err, { context: 'shift-assign' })).toBe('This person is deactivated.');
    expect(errorMessage(err, { context: 'trade' })).toBe(
      'This exchange was already handled. The page has been refreshed.',
    );
  });

  it('words SELF_APPROVAL_FORBIDDEN for exchanges', () => {
    const err = new ApiError(403, {
      error: { code: 'SELF_APPROVAL_FORBIDDEN', message: 'x' },
    });
    expect(errorMessage(err, { context: 'trade' })).toBe(
      'Another manager has to approve an exchange you are part of.',
    );
  });

  it('words TRADE_CONFLICT and TRADE_EXPIRED as list problems in the trade-options context', () => {
    const conflict = new ApiError(409, { error: { code: 'TRADE_CONFLICT', message: 'x' } });
    const expired = new ApiError(409, { error: { code: 'TRADE_EXPIRED', message: 'x' } });
    expect(errorMessage(conflict, { context: 'trade-options' })).toBe(
      "This shift is already in a give-away or exchange request, so it can't be exchanged right now.",
    );
    expect(errorMessage(expired, { context: 'trade-options' })).toBe(
      'This shift starts too soon to be exchanged.',
    );
  });

  it('keeps the default copy for other codes in the trade-options context', () => {
    const err = new ApiError(503, { error: { code: 'SERVICE_UNAVAILABLE', message: 'x' } });
    expect(errorMessage(err, { context: 'trade-options' })).toBe(errorMessage(err));
  });

  it('turns rule codes into plain English', () => {
    expect(ruleLabels(['OVERLAP', 'DAILY_LIMIT'])).toBe(
      'Overlaps another shift, Over the daily hour limit',
    );
    expect(ruleLabels([])).toBe('');
  });

  it('names failed rules per person for TRADE_INELIGIBLE when parties are given', () => {
    const err = new ApiError(422, {
      error: {
        code: 'TRADE_INELIGIBLE',
        message: 'x',
        details: { initiator: ['OVERLAP'], counterparty: [] },
      },
    });
    expect(errorMessage(err, { parties: { initiator: 'Ana', counterparty: 'Ben' } })).toBe(
      'This exchange no longer works with the scheduling rules. Ana: Overlaps another shift. Nothing was swapped.',
    );
    expect(errorMessage(err)).toBe(
      'This exchange no longer works with the scheduling rules. Nothing was swapped.',
    );
  });
});
