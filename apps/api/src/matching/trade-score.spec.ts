import type { Preference } from '@shiftswap/shared';
import { DateTime } from 'luxon';
import {
  rankTradeOptions,
  scoreTradeOption,
  TRADE_WEIGHTS,
  type TradeScoreInput,
} from './trade-score';

const TZ = 'Europe/Berlin';
const at = (s: string) => DateTime.fromISO(s, { zone: TZ }).toJSDate();
const iv = (id: string, a: string, b: string) => ({ id, startAt: at(a), endAt: at(b) });
const MINE = iv('mine', '2026-11-10T10:00', '2026-11-10T14:00');

const base: TradeScoreInput = {
  outgoing: MINE,
  incoming: iv('a', '2026-11-11T10:00', '2026-11-11T14:00'),
  mine: { incoming: 'NEUTRAL', outgoing: 'NEUTRAL' },
  theirs: { incoming: 'NEUTRAL', outgoing: 'NEUTRAL' },
  ownerInterested: false,
};
const prefs = (
  mi: Preference,
  mo: Preference,
  ti: Preference,
  to: Preference,
): Pick<TradeScoreInput, 'mine' | 'theirs'> => ({
  mine: { incoming: mi, outgoing: mo },
  theirs: { incoming: ti, outgoing: to },
});

describe('scoreTradeOption', () => {
  it('neutral, same duration, next day: 13 + 13 + 25 + 0 + 9 = 60', () => {
    const s = scoreTradeOption(base, TZ);
    expect(s.breakdown).toEqual({
      mine: 13,
      theirs: 13,
      penalty: 0,
      duration: 25,
      interest: 0,
      closeness: 9,
    });
    expect(s.total).toBe(60);
    expect(s.matchType).toBe('POTENTIAL');
    expect(s.reasons).toEqual(['SAME_DURATION', 'SCHEDULES_COMPATIBLE']);
    expect(s.durationDeltaMin).toBe(0);
  });

  it('both sides move from AVOID to PREFERRED: 25 + 25', () => {
    const s = scoreTradeOption(
      { ...base, ...prefs('PREFERRED', 'AVOID', 'PREFERRED', 'AVOID') },
      TZ,
    );
    expect(s.breakdown.mine).toBe(25);
    expect(s.breakdown.theirs).toBe(25);
    expect(s.breakdown.penalty).toBe(0);
    expect(s.reasons).toContain('PREFERRED_TIME');
    expect(s.reasons).not.toContain('BETTER_FIT');
  });

  it('BETTER_FIT when the caller moves AVOID -> NEUTRAL', () => {
    const s = scoreTradeOption({ ...base, ...prefs('NEUTRAL', 'AVOID', 'NEUTRAL', 'NEUTRAL') }, TZ);
    expect(s.reasons).toContain('BETTER_FIT');
    expect(s.reasons).not.toContain('PREFERRED_TIME');
    expect(s.breakdown.mine).toBe(18);
  });

  it('penalises a swap that helps me but puts the coworker in an avoided time', () => {
    const s = scoreTradeOption(
      { ...base, ...prefs('PREFERRED', 'NEUTRAL', 'AVOID', 'NEUTRAL') },
      TZ,
    );
    expect(s.breakdown).toMatchObject({ mine: 25, theirs: 0, penalty: 15 });
    expect(s.total).toBeLessThan(scoreTradeOption(base, TZ).total);
  });

  it('applies the penalty once, whichever side improves into the other side avoided time', () => {
    // The caller improves, the coworker lands in AVOID.
    const mineHelped = scoreTradeOption(
      { ...base, ...prefs('NEUTRAL', 'AVOID', 'AVOID', 'AVOID') },
      TZ,
    );
    expect(mineHelped.breakdown.penalty).toBe(15);
    // The coworker improves, the caller lands in AVOID.
    const theirsHelped = scoreTradeOption(
      { ...base, ...prefs('AVOID', 'NEUTRAL', 'PREFERRED', 'AVOID') },
      TZ,
    );
    expect(theirsHelped.breakdown.penalty).toBe(15);
    // Nobody improves: no penalty even though both land in AVOID.
    const none = scoreTradeOption({ ...base, ...prefs('AVOID', 'AVOID', 'AVOID', 'AVOID') }, TZ);
    expect(none.breakdown.penalty).toBe(0);
  });

  it('AVOID for me adds AVOID_TIME last and never PREFERRED_TIME', () => {
    const s = scoreTradeOption(
      { ...base, ...prefs('AVOID', 'NEUTRAL', 'NEUTRAL', 'NEUTRAL'), ownerInterested: true },
      TZ,
    );
    expect(s.reasons[s.reasons.length - 1]).toBe('AVOID_TIME');
    expect(s.reasons).not.toContain('PREFERRED_TIME');
  });

  it('duration: 2 h apart = 13 points, 4 h or more = 0', () => {
    const two = scoreTradeOption(
      { ...base, incoming: iv('a', '2026-11-11T10:00', '2026-11-11T16:00') },
      TZ,
    );
    expect(two.breakdown.duration).toBe(13);
    expect(two.durationDeltaMin).toBe(120);
    expect(two.reasons).not.toContain('SAME_DURATION');
    const four = scoreTradeOption(
      { ...base, incoming: iv('a', '2026-11-11T10:00', '2026-11-11T18:00') },
      TZ,
    );
    expect(four.breakdown.duration).toBe(0);
    const shorter = scoreTradeOption(
      { ...base, incoming: iv('a', '2026-11-11T10:00', '2026-11-11T12:00') },
      TZ,
    );
    expect(shorter.durationDeltaMin).toBe(-120);
    expect(shorter.breakdown.duration).toBe(13);
  });

  it('coworker interest adds 15, MUTUAL_INTEREST and COWORKER_INTERESTED first', () => {
    const s = scoreTradeOption({ ...base, ownerInterested: true }, TZ);
    expect(s.breakdown.interest).toBe(15);
    expect(s.matchType).toBe('MUTUAL_INTEREST');
    expect(s.reasons[0]).toBe('COWORKER_INTERESTED');
    expect(s.total).toBe(75);
  });

  it('same local day adds SAME_DAY; closeness is 10 at equal starts and 0 at 14 days', () => {
    const same = scoreTradeOption(
      { ...base, incoming: iv('a', '2026-11-10T10:00', '2026-11-10T14:00') },
      TZ,
    );
    expect(same.reasons).toEqual(['SAME_DURATION', 'SAME_DAY', 'SCHEDULES_COMPATIBLE']);
    expect(same.breakdown.closeness).toBe(10);
    const far = scoreTradeOption(
      { ...base, incoming: iv('a', '2026-11-24T10:00', '2026-11-24T14:00') },
      TZ,
    );
    expect(far.breakdown.closeness).toBe(0);
    expect(far.reasons).not.toContain('SAME_DAY');
  });

  it('handles members with no stored preferences (all NEUTRAL) without special cases', () => {
    expect(scoreTradeOption(base, TZ).breakdown).toMatchObject({ mine: 13, theirs: 13 });
  });

  it('never goes below 0 and is an integer, for every preference combination', () => {
    const all: Preference[] = ['PREFERRED', 'NEUTRAL', 'AVOID'];
    for (const mi of all)
      for (const mo of all)
        for (const ti of all)
          for (const to of all) {
            const s = scoreTradeOption(
              {
                ...base,
                incoming: iv('a', '2026-12-30T10:00', '2026-12-30T18:00'),
                ...prefs(mi, mo, ti, to),
              },
              TZ,
            );
            expect(s.total).toBeGreaterThanOrEqual(0);
            expect(Number.isInteger(s.total)).toBe(true);
          }
  });

  it('maximum is 100', () => {
    const s = scoreTradeOption(
      {
        ...base,
        incoming: iv('a', '2026-11-10T10:00', '2026-11-10T14:00'),
        ...prefs('PREFERRED', 'AVOID', 'PREFERRED', 'AVOID'),
        ownerInterested: true,
      },
      TZ,
    );
    expect(s.total).toBe(100);
    const w = TRADE_WEIGHTS;
    expect(
      2 * (w.incoming.PREFERRED + w.change.better) +
        w.durationMax +
        w.coworkerInterested +
        w.closenessMax,
    ).toBe(100);
  });
});

describe('rankTradeOptions', () => {
  const permutations = <T>(xs: T[]): T[][] =>
    xs.length <= 1
      ? [xs]
      : xs.flatMap((x, i) =>
          permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]),
        );
  const opt = (id: string, day: string, over: Partial<TradeScoreInput> = {}) => ({
    ...base,
    incoming: iv(id, `2026-11-${day}T10:00`, `2026-11-${day}T14:00`),
    ...over,
  });

  it('rank: score desc, then closest start, then id, whatever the input order', () => {
    // 'b' (1 day after) and 'c' (1 day before) are equally close; 'd' is 2 days away but its
    // closeness rounds to the same 9 points, so all three tie on score.
    const b = opt('b', '11');
    const c = opt('c', '09');
    const far = opt('d', '12');
    expect(scoreTradeOption(b, TZ).total).toBe(scoreTradeOption(c, TZ).total);
    const expected = ['b', 'c', 'd'];
    for (const p of permutations([b, c, far])) {
      expect(rankTradeOptions(p, TZ).map((o) => o.incoming.id)).toEqual(expected);
    }
    expect(scoreTradeOption(far, TZ).total).toBe(scoreTradeOption(b, TZ).total);
  });

  it('breaks an equal-score tie by closest start', () => {
    const near = opt('z', '11');
    const farther = opt('a', '12');
    expect(scoreTradeOption(near, TZ).total).toBe(scoreTradeOption(farther, TZ).total);
    for (const p of permutations([near, farther])) {
      expect(rankTradeOptions(p, TZ).map((o) => o.incoming.id)).toEqual(['z', 'a']);
    }
  });

  it('does not mutate the input array', () => {
    const input = [opt('b', '11'), opt('a', '11')];
    const copy = [...input];
    rankTradeOptions(input, TZ);
    expect(input).toEqual(copy);
  });

  it('preferences outweigh duration: a same-duration AVOID/AVOID option ranks below a 1 h-different PREFERRED/PREFERRED one', () => {
    const avoid = opt('avoid', '11', prefs('AVOID', 'NEUTRAL', 'AVOID', 'NEUTRAL'));
    const liked: TradeScoreInput = {
      ...base,
      incoming: iv('liked', '2026-11-11T10:00', '2026-11-11T15:00'),
      ...prefs('PREFERRED', 'NEUTRAL', 'PREFERRED', 'NEUTRAL'),
    };
    expect(rankTradeOptions([avoid, liked], TZ).map((o) => o.incoming.id)).toEqual([
      'liked',
      'avoid',
    ]);
  });

  it('interest does not beat a clearly conflicting swap: mutual + AVOID for both ranks below potential + PREFERRED for both', () => {
    const mutual = opt('mutual', '11', {
      ...prefs('AVOID', 'NEUTRAL', 'AVOID', 'NEUTRAL'),
      ownerInterested: true,
    });
    const potential = opt('potential', '11', prefs('PREFERRED', 'NEUTRAL', 'PREFERRED', 'NEUTRAL'));
    expect(rankTradeOptions([mutual, potential], TZ).map((o) => o.incoming.id)).toEqual([
      'potential',
      'mutual',
    ]);
  });
});
