import type { TradeDto, TradeOptionDto, TradeShiftDto } from '@shiftswap/shared';

/** ISO instant `h` hours from now (negative = past). */
export const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

export const tradeShift = (id: string, startH: number, extra: Partial<TradeShiftDto> = {}) => ({
  id,
  startAt: hours(startH),
  endAt: hours(startH + 5),
  requiredSkillIds: ['sk1'],
  location: 'Front',
  ...extra,
});

/** Caller is `mem-1` (TEST_ORG). Default: caller proposed to Ben. */
export const trade = (extra: Partial<TradeDto> = {}): TradeDto => ({
  id: 't1',
  status: 'PROPOSED',
  version: 4,
  expiresAt: hours(24),
  initiatorMembershipId: 'mem-1',
  initiatorName: 'Me',
  counterpartyMembershipId: 'mem-2',
  counterpartyName: 'Ben',
  initiatorShift: tradeShift('s1', 48),
  counterpartyShift: tradeShift('s2', 72, { location: 'Bar' }),
  initiatorConsentedAt: hours(-1),
  counterpartyConsentedAt: null,
  resolvedAt: null,
  resolutionReason: null,
  createdAt: hours(-1),
  ...extra,
});

/** Someone else proposed to the caller. */
export const incoming = (extra: Partial<TradeDto> = {}): TradeDto =>
  trade({
    id: 't2',
    initiatorMembershipId: 'mem-2',
    initiatorName: 'Ben',
    counterpartyMembershipId: 'mem-1',
    counterpartyName: 'Me',
    ...extra,
  });

export const option = (extra: Partial<TradeOptionDto> = {}): TradeOptionDto => ({
  shift: tradeShift('s9', 96, { location: 'Terrace' }),
  ownerMembershipId: 'mem-2',
  ownerName: 'Ben',
  matchType: 'POTENTIAL',
  reasons: ['PREFERRED_TIME', 'SCHEDULES_COMPATIBLE'],
  durationDeltaMin: 60,
  ...extra,
});
