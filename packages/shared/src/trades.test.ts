import { describe, expect, it } from 'vitest';
import {
  ACTIVE_TRADE_STATUSES,
  proposeTradeSchema,
  TRADE_STATUSES,
  tradeReasonLabels,
  tradeVersionSchema,
  type TradeOptionReasons,
} from './trades';

const A = '0b7c1b8e-6f1a-4c55-9a51-2f3c1a7d9e01';
const B = '0b7c1b8e-6f1a-4c55-9a51-2f3c1a7d9e02';

describe('trade contracts', () => {
  it('lists the active statuses as a subset of all statuses', () => {
    for (const s of ACTIVE_TRADE_STATUSES) expect(TRADE_STATUSES).toContain(s);
  });

  it('accepts a proposal of two uuids and rejects anything else', () => {
    expect(proposeTradeSchema.parse({ myShiftId: A, theirShiftId: B })).toEqual({
      myShiftId: A,
      theirShiftId: B,
    });
    expect(proposeTradeSchema.safeParse({ myShiftId: 'x', theirShiftId: B }).success).toBe(false);
    expect(proposeTradeSchema.safeParse({ myShiftId: A }).success).toBe(false);
  });

  it('requires a positive integer version', () => {
    expect(tradeVersionSchema.parse({ version: 1 })).toEqual({ version: 1 });
    expect(tradeVersionSchema.safeParse({ version: 0 }).success).toBe(false);
    expect(tradeVersionSchema.safeParse({ version: 1.5 }).success).toBe(false);
  });
});

describe('tradeReasonLabels', () => {
  const base: TradeOptionReasons = { hoursDeltaMin: 0, myPreference: 'NEUTRAL', sameDay: false };

  it('says same hours when nothing changes', () => {
    expect(tradeReasonLabels(base)).toEqual(['Same scheduled hours']);
  });

  it('names whole and fractional hour differences in both directions', () => {
    expect(tradeReasonLabels({ ...base, hoursDeltaMin: 120 })).toEqual(['2 h more for you']);
    expect(tradeReasonLabels({ ...base, hoursDeltaMin: -90 })).toEqual(['1.5 h fewer for you']);
  });

  it('adds same day and preference labels after the hours label', () => {
    expect(tradeReasonLabels({ ...base, sameDay: true, myPreference: 'PREFERRED' })).toEqual([
      'Same scheduled hours',
      'Same day',
      'Fits your preferred times',
    ]);
    expect(tradeReasonLabels({ ...base, myPreference: 'AVOID' })).toEqual([
      'Same scheduled hours',
      'In a time you prefer to avoid',
    ]);
  });
});
