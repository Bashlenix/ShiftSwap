import { describe, expect, it } from 'vitest';
import {
  ACTIVE_TRADE_STATUSES,
  proposeTradeSchema,
  TRADE_STATUSES,
  tradeReasonLabels,
  tradeVersionSchema,
  TRADE_REASON_CODES,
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
  it('labels a mutual, preferred, same-duration option in code order', () => {
    expect(
      tradeReasonLabels({
        reasons: ['COWORKER_INTERESTED', 'PREFERRED_TIME', 'SAME_DURATION', 'SCHEDULES_COMPATIBLE'],
        durationDeltaMin: 0,
      }),
    ).toEqual([
      'Coworker has expressed interest in exchanging',
      'Matches your preferred hours',
      'Same scheduled duration',
      'Both schedules are compatible',
    ]);
  });

  it('words duration differences as scheduled time, never pay', () => {
    expect(tradeReasonLabels({ reasons: ['SCHEDULES_COMPATIBLE'], durationDeltaMin: 90 })).toEqual([
      '1 h 30 min longer than your shift',
      'Both schedules are compatible',
    ]);
    const first = (durationDeltaMin: number) =>
      tradeReasonLabels({ reasons: ['SCHEDULES_COMPATIBLE'], durationDeltaMin })[0];
    expect(first(45)).toBe('45 min longer than your shift');
    expect(first(2)).toBe('2 min longer than your shift');
    expect(first(120)).toBe('2 h longer than your shift');
    expect(first(-180)).toBe('3 h shorter than your shift');
    expect(first(-120)).toBe('2 h shorter than your shift');
    expect(first(0)).toBe('Same scheduled duration');
    expect(tradeReasonLabels({ reasons: [], durationDeltaMin: 0 })).toEqual([
      'Same scheduled duration',
    ]);
  });

  it('puts the avoid warning last', () => {
    expect(
      tradeReasonLabels({
        reasons: ['SCHEDULES_COMPATIBLE', 'AVOID_TIME'],
        durationDeltaMin: 0,
      }).at(-1),
    ).toBe('In a time you prefer to avoid');
  });

  it('never uses the word "willing" or a money word', () => {
    const all = tradeReasonLabels({ reasons: [...TRADE_REASON_CODES], durationDeltaMin: 30 }).join(
      ' ',
    );
    expect(all).not.toMatch(/willing|pay|earn|wage|tip/i);
  });
});
