import type { ShiftDto } from '@shiftswap/shared';
import { describe, expect, it } from 'vitest';
import { movePatch } from './move';

const TZ = 'Europe/Berlin';
const shift = (over: Partial<ShiftDto> = {}): ShiftDto => ({
  id: 's1',
  // Mon 2 Nov 2026, 09:00–17:00 Berlin (UTC+1).
  startAt: '2026-11-02T08:00:00.000Z',
  endAt: '2026-11-02T16:00:00.000Z',
  requiredSkillIds: [],
  assignedMembershipId: 'm1',
  location: null,
  notes: null,
  version: 1,
  openOfferId: null,
  openToExchange: false,
  ...over,
});

describe('movePatch', () => {
  it('returns null when dropped on its own cell', () => {
    expect(movePatch(shift(), '2026-11-02', 'm1', TZ)).toBeNull();
  });

  it('moves the day and keeps the wall-clock time and length', () => {
    expect(movePatch(shift(), '2026-11-04', 'm1', TZ)).toEqual({
      startAt: '2026-11-04T08:00:00.000Z',
      endAt: '2026-11-04T16:00:00.000Z',
    });
  });

  it('only changes the assignee when dropped in another row on the same day', () => {
    expect(movePatch(shift(), '2026-11-02', 'm2', TZ)).toEqual({ assignedMembershipId: 'm2' });
    expect(movePatch(shift(), '2026-11-02', null, TZ)).toEqual({ assignedMembershipId: null });
  });

  it('keeps 09:00 local across a DST change', () => {
    // Fri 23 Oct 2026 09:00 CEST (UTC+2) -> Mon 26 Oct 09:00 CET (UTC+1).
    const summer = shift({
      startAt: '2026-10-23T07:00:00.000Z',
      endAt: '2026-10-23T15:00:00.000Z',
    });
    expect(movePatch(summer, '2026-10-26', 'm1', TZ)).toEqual({
      startAt: '2026-10-26T08:00:00.000Z',
      endAt: '2026-10-26T16:00:00.000Z',
    });
  });

  it('keeps an overnight shift overnight', () => {
    const night = shift({ startAt: '2026-11-02T21:00:00.000Z', endAt: '2026-11-03T05:00:00.000Z' });
    expect(movePatch(night, '2026-11-05', 'm1', TZ)).toEqual({
      startAt: '2026-11-05T21:00:00.000Z',
      endAt: '2026-11-06T05:00:00.000Z',
    });
  });
});
