import { TRADE_STATUSES } from '@shiftswap/shared';
import { describe, expect, it } from 'vitest';
import { statusSentence, TRADE_BADGES } from './trade-copy';
import { hours, incoming, trade } from './test-fixtures';

describe('trade copy', () => {
  it('has a badge for every status', () => {
    for (const s of TRADE_STATUSES) expect(TRADE_BADGES[s].label).toBeTruthy();
  });

  it.each([
    [trade(), /Waiting for Ben to accept or decline/],
    [incoming(), /Ben asked to exchange shifts with you/],
    [trade({ status: 'PENDING_MANAGER_APPROVAL' }), /Waiting for a manager to approve/],
    [trade({ status: 'APPROVED' }), /exchange is complete/i],
    [trade({ status: 'REJECTED', resolutionReason: 'REJECTED' }), /manager rejected/i],
    [trade({ status: 'CANCELLED', resolutionReason: 'WITHDRAWN' }), /withdrawn/i],
    [trade({ status: 'EXPIRED', resolutionReason: 'EXPIRED' }), /expired/i],
    [trade({ status: 'DECLINED', resolutionReason: 'DECLINED' }), /declined/i],
  ])('sentence %#', (t, re) => {
    expect(statusSentence(t, 'mem-1')).toMatch(re);
  });

  it('says the counterparty withdrew their agreement when they declined after consenting', () => {
    const done = {
      status: 'DECLINED',
      resolutionReason: 'DECLINED',
      counterpartyConsentedAt: hours(-1),
    } as const;
    expect(statusSentence(trade(done), 'mem-1')).toMatch(
      /^Ben withdrew their agreement to this exchange\. Nothing was swapped/,
    );
    expect(statusSentence(incoming(done), 'mem-1')).toMatch(
      /^You withdrew your agreement to this exchange\. Nothing was swapped/,
    );
  });

  it('names both people, never "you", for someone who is not part of the trade', () => {
    const others = {
      initiatorMembershipId: 'mem-2',
      initiatorName: 'Ana',
      counterpartyMembershipId: 'mem-3',
    } as const;
    expect(statusSentence(trade(others), 'mem-1')).toBe(
      'Waiting for Ben to accept or decline. Shifts do not change until a manager approves.',
    );
    expect(statusSentence(trade({ ...others, status: 'APPROVED' }), 'mem-1')).toBe(
      'The exchange is complete. Ana and Ben have swapped shifts.',
    );
    for (const status of ['PENDING_MANAGER_APPROVAL', 'DECLINED', 'CANCELLED'] as const)
      expect(statusSentence(trade({ ...others, status }), 'mem-1')).not.toMatch(/\byou/i);
  });

  it.each([
    ['SHIFT_CHANGED', /shift was changed/i],
    ['SHIFT_DELETED', /shift was removed/i],
    ['MEMBER_DEACTIVATED', /no longer active/i],
    ['RECHECK_FAILED', /no longer fits/i],
  ] as const)('invalidated by %s', (reason, re) => {
    const s = statusSentence(trade({ status: 'INVALIDATED', resolutionReason: reason }), 'mem-1');
    expect(s).toMatch(re);
    expect(s).toMatch(/nothing was swapped/i);
  });

  it.each([null, 'DECLINED'] as const)('invalidated with reason %s uses neutral copy', (reason) => {
    const s = statusSentence(trade({ status: 'INVALIDATED', resolutionReason: reason }), 'mem-1');
    expect(s).toMatch(/^This exchange was closed\. Nothing was swapped/);
  });
});
