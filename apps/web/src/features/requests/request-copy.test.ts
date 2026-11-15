import type { OfferSummaryDto } from '@shiftswap/shared';
import { describe, expect, it } from 'vitest';
import { giveAwayView, takeView } from './request-copy';

const ME = 'mem-1';

const offer = (extra: Partial<OfferSummaryDto> = {}, assignedTo: string | null = ME) =>
  ({
    id: 'o1',
    kind: 'GIVE_AWAY',
    status: 'OPEN',
    expiresAt: '2030-01-02T00:00:00.000Z',
    version: 1,
    shift: {
      id: 's1',
      startAt: '2030-01-03T08:00:00.000Z',
      endAt: '2030-01-03T16:00:00.000Z',
      requiredSkillIds: [],
      assignedMembershipId: assignedTo,
      location: null,
      notes: null,
      version: 1,
      openOfferId: null,
      openToExchange: false,
    },
    originalOwnerMembershipId: ME,
    originalOwnerName: 'Me',
    myAcceptanceStatus: null,
    pendingCount: 0,
    ...extra,
  }) satisfies OfferSummaryDto as OfferSummaryDto;

describe('giveAwayView', () => {
  it('an open give-away nobody asked for waits for a coworker and stays mine', () => {
    const v = giveAwayView(offer(), ME);
    expect(v.badge.label).toBe('Awaiting coworker');
    expect(v.sentence).toMatch(/not guaranteed/);
    expect(v.responsibility).toBe('You are still assigned to this shift until a manager approves.');
    expect(v.active).toBe(true);
  });

  it('an open give-away with candidates waits for a manager', () => {
    const one = giveAwayView(offer({ pendingCount: 1 }), ME);
    expect(one.badge.label).toBe('Awaiting manager');
    expect(one.sentence).toBe('1 colleague has asked to take it. A manager decides who gets it.');
    expect(giveAwayView(offer({ pendingCount: 3 }), ME).sentence).toMatch(/^3 colleagues have/);
  });

  it('an approved give-away is no longer mine', () => {
    const v = giveAwayView(offer({ status: 'APPROVED' }, 'mem-2'), ME);
    expect(v.badge.label).toBe('Approved');
    expect(v.responsibility).toBe('This shift is no longer yours.');
    expect(v.active).toBe(false);
  });

  it.each([
    ['REJECTED', 'Rejected', /manager rejected/],
    ['CANCELLED', 'Cancelled', /withdrawn or cancelled/],
    ['EXPIRED', 'Expired', /in time/],
  ] as const)('%s keeps the shift with me', (status, label, sentence) => {
    const v = giveAwayView(offer({ status }), ME);
    expect(v.badge.label).toBe(label);
    expect(v.sentence).toMatch(sentence);
    expect(v.responsibility).toBe('This shift stayed yours.');
    expect(v.active).toBe(false);
  });

  it('reads responsibility from the real assignment, not from the status', () => {
    // Cancelled because a manager reassigned the shift.
    expect(giveAwayView(offer({ status: 'CANCELLED' }, 'mem-2'), ME).responsibility).toBe(
      'This shift is no longer yours.',
    );
  });
});

describe('takeView', () => {
  const theirs = (extra: Partial<OfferSummaryDto>, assignedTo: string | null = 'mem-2') =>
    offer({ originalOwnerMembershipId: 'mem-2', originalOwnerName: 'Anna', ...extra }, assignedTo);

  it('a pending request waits for a manager and is not my shift yet', () => {
    const v = takeView(theirs({ myAcceptanceStatus: 'PENDING' }), ME);
    expect(v.badge.label).toBe('Awaiting manager');
    expect(v.responsibility).toBe('This is not your shift yet.');
    expect(v.active).toBe(true);
  });

  it('never shows a request as waiting once the offer has ended', () => {
    const v = takeView(theirs({ myAcceptanceStatus: 'PENDING', status: 'EXPIRED' }), ME);
    expect(v.active).toBe(false);
    expect(v.badge.label).toBe('Not selected');
  });

  it('an approved request puts the shift on my schedule', () => {
    const v = takeView(theirs({ myAcceptanceStatus: 'SELECTED', status: 'APPROVED' }, ME), ME);
    expect(v.badge.label).toBe('Approved');
    expect(v.responsibility).toBe('This shift is on your schedule.');
  });

  it('words a taken open shift as taken, not approved by a manager', () => {
    const v = takeView(
      theirs({ kind: 'OPEN_SHIFT', myAcceptanceStatus: 'SELECTED', status: 'FILLED' }, ME),
      ME,
    );
    expect(v.sentence).toBe('You took this open shift.');
    expect(v.badge.label).toBe('Taken');
  });

  it.each([
    ['APPROVED', /chose another colleague/],
    ['REJECTED', /rejected the give-away/],
    ['CANCELLED', /was withdrawn/],
    ['EXPIRED', /expired before/],
  ] as const)('explains not selected after the offer was %s', (status, sentence) => {
    const v = takeView(theirs({ myAcceptanceStatus: 'NOT_SELECTED', status }), ME);
    expect(v.badge.label).toBe('Not selected');
    expect(v.sentence).toMatch(sentence);
    expect(v.responsibility).toBe('Nothing changed in your schedule.');
  });

  it('explains withdrawn and invalidated requests', () => {
    expect(takeView(theirs({ myAcceptanceStatus: 'WITHDRAWN' }), ME).badge.label).toBe('Withdrawn');
    const invalid = takeView(theirs({ myAcceptanceStatus: 'INVALIDATED' }), ME);
    expect(invalid.badge.label).toBe('No longer valid');
    expect(invalid.sentence).toMatch(/changed/);
  });
});
