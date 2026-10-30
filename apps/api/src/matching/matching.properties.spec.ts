// Property-based tests: fast-check generates many random inputs and checks that each
// rule holds for all of them. A failure prints the smallest input that breaks it, and the
// seed to replay it. Expected values are worked out independently of the code under test.
import fc from 'fast-check';
import { DateTime } from 'luxon';
import {
  PREFERENCE_SLOTS,
  PREFERENCE_VALUES,
  type PreferenceEntry,
  type RuleCode,
} from '@shiftswap/shared';
import { checkEligibility } from './eligibility';
import { preferenceForShift, slotOf, touchedSlots } from './preference';
import { rankByScore, scoreCandidate, type Preference } from './ranking';
import { overlaps, weekKey, weekWindow } from './time';
import type { Candidate, EligibilityContext, Interval, ScheduledShift, TargetShift } from './types';

const MIN_MS = 60_000;
const SLOT_MS = 15 * MIN_MS;
// DST in both hemispheres, a half-hour offset and no DST at all.
const TIMEZONES = ['Europe/Berlin', 'America/New_York', 'Pacific/Auckland', 'Asia/Kolkata', 'UTC'];
const RANGE_START = Date.UTC(2026, 0, 1);
const RANGE_SLOTS = 3 * 365 * 96;
// Eligibility scenarios cover one week from one of these days, each a few days before a
// DST switch (Berlin, New York, Auckland) except the first, so day and week sums cross it.
const SCENARIO_ANCHORS = [
  Date.UTC(2026, 0, 2),
  Date.UTC(2026, 2, 5),
  Date.UTC(2026, 2, 26),
  Date.UTC(2026, 3, 2),
  Date.UTC(2026, 8, 24),
  Date.UTC(2026, 9, 22),
  Date.UTC(2026, 9, 29),
];
// Exact-boundary bugs (> vs >=) need enough runs to hit the boundary reliably.
const BOUNDARY_RUNS = { numRuns: 1000 };

const tzArb = fc.constantFrom(...TIMEZONES);
const instantArb = fc
  .integer({ min: 0, max: RANGE_SLOTS * 15 })
  .map((m) => new Date(RANGE_START + m * MIN_MS));

/** Intervals on a 15-minute grid from `anchor`, 15 min up to `maxSlots` slots long. */
function gridIntervalArb(
  anchor: number,
  startSlots: number,
  maxSlots: number,
): fc.Arbitrary<Interval> {
  return fc
    .record({
      start: fc.integer({ min: 0, max: startSlots }),
      len: fc.integer({ min: 1, max: maxSlots }),
    })
    .map(({ start, len }) => ({
      startAt: new Date(anchor + start * SLOT_MS),
      endAt: new Date(anchor + (start + len) * SLOT_MS),
    }));
}

// Any shift up to 16 h in three years, for time and preference helpers.
const intervalArb = gridIntervalArb(RANGE_START, RANGE_SLOTS, 64);
// Shifts up to 12 h within one week, so overlap, rest and limit rules actually trigger.
const weekIntervalArb = (anchor: number) => gridIntervalArb(anchor, 7 * 96, 48);
// Limits on the same 15-minute grid as shifts, so "exactly at the limit" comes up often.
const gridMinArb = (max: number) => fc.integer({ min: 0, max: max / 15 }).map((n) => n * 15);
const skillsArb = fc.subarray(['A', 'B', 'C']);

interface Scenario {
  ctx: EligibilityContext;
  shift: TargetShift;
  extra: Interval;
  away: Interval;
}

const scenarioArb: fc.Arbitrary<Scenario> = fc.constantFrom(...SCENARIO_ANCHORS).chain((anchor) =>
  fc.record({
    ctx: fc.record({
      org: fc.record({
        timezone: tzArb,
        defaultWeeklyLimitMin: gridMinArb(3600),
        minRestMin: gridMinArb(720),
        maxDailyMin: gridMinArb(960),
      }),
      candidate: fc.record<Candidate>({
        id: fc.constantFrom('m1', 'm2'),
        status: fc.constantFrom('ACTIVE', 'DEACTIVATED'),
        hasLogin: fc.boolean(),
        skillIds: skillsArb,
        weeklyLimitMin: fc.option(gridMinArb(3600), { nil: null }),
      }),
      candidateShifts: fc
        .array(weekIntervalArb(anchor), { maxLength: 8 })
        .map((list): ScheduledShift[] =>
          list.map((interval, idx) => ({ ...interval, id: `s${idx}` })),
        ),
      unavailability: fc.array(weekIntervalArb(anchor), { maxLength: 3 }),
    }),
    shift: fc
      .record({
        interval: weekIntervalArb(anchor),
        requiredSkillIds: skillsArb,
        assignedMembershipId: fc.constantFrom('m1', 'm2', null),
      })
      .map(({ interval, ...rest }): TargetShift => ({ id: 't', ...interval, ...rest })),
    extra: weekIntervalArb(anchor),
    away: weekIntervalArb(anchor),
  }),
);

const preferenceArb = fc.constantFrom<Preference>('PREFERRED', 'NEUTRAL', 'AVOID');
const scoreInputArb = fc.record({
  preference: preferenceArb,
  weeklyMinutesAfter: fc.integer({ min: 0, max: 6000 }),
  weeklyLimitMin: fc.integer({ min: 0, max: 6000 }),
  swapsLast30Days: fc.integer({ min: 0, max: 50 }),
});
const entriesArb: fc.Arbitrary<PreferenceEntry[]> = fc.uniqueArray(
  fc.record({
    weekday: fc.integer({ min: 0, max: 6 }),
    slot: fc.constantFrom(...PREFERENCE_SLOTS),
    value: fc.constantFrom(...PREFERENCE_VALUES),
  }),
  { selector: (e) => `${e.weekday}:${e.slot}`, maxLength: 21 },
);

const failedRulesOf = (ctx: EligibilityContext, shift: TargetShift) =>
  checkEligibility(ctx, shift).failedRules;
const isSubset = <T>(a: T[], b: T[]) => a.every((x) => b.includes(x));
const local = (at: Date, tz: string) => DateTime.fromJSDate(at, { zone: tz });
const minutes = (i: Interval) => (i.endAt.getTime() - i.startAt.getTime()) / MIN_MS;
/** Minutes between the earlier interval's end and the later one's start; negative on overlap. */
const gapMin = (a: Interval, b: Interval) =>
  (Math.max(a.startAt.getTime(), b.startAt.getTime()) -
    Math.min(a.endAt.getTime(), b.endAt.getTime())) /
  MIN_MS;

/** Slots touched by the shift, found by stepping through it 15 minutes at a time. */
function steppedSlots(shift: Interval, tz: string) {
  const slots: string[] = [];
  for (let t = shift.startAt.getTime(); t < shift.endAt.getTime(); t += SLOT_MS) {
    const slot = slotOf(local(new Date(t), tz).hour);
    if (!slots.includes(slot)) slots.push(slot);
  }
  return slots;
}

/** Sort by position in the original array, to compare two arrays as sets of the same objects. */
function byIdentity<T>(original: T[]) {
  return (a: T, b: T) => original.indexOf(a) - original.indexOf(b);
}

describe('time properties', () => {
  it('overlap is symmetric and an interval overlaps itself', () => {
    fc.assert(
      fc.property(intervalArb, intervalArb, (a, b) => {
        expect(overlaps(a, b)).toBe(overlaps(b, a));
        expect(overlaps(a, a)).toBe(true);
      }),
    );
  });

  it('back-to-back intervals never overlap', () => {
    fc.assert(
      fc.property(intervalArb, fc.integer({ min: 1, max: 960 }), (a, len) => {
        const next = { startAt: a.endAt, endAt: new Date(a.endAt.getTime() + len * MIN_MS) };
        expect(overlaps(a, next)).toBe(false);
      }),
    );
  });

  it('the week window runs from Monday 00:00 local to the next Monday 00:00 local', () => {
    fc.assert(
      fc.property(instantArb, tzArb, (at, tz) => {
        const week = weekWindow(at, tz);
        expect(week.startAt <= at && at < week.endAt).toBe(true);
        for (const edge of [week.startAt, week.endAt]) {
          const l = local(edge, tz);
          expect([l.weekday, l.hour, l.minute]).toEqual([1, 0, 0]);
        }
        expect([167, 168, 169]).toContain(minutes(week) / 60);
        expect(weekKey(week.startAt, tz)).toBe(weekKey(at, tz));
      }),
    );
  });
});

describe('eligibility properties', () => {
  it('eligible exactly when no rule failed; rules are unique and in fixed order', () => {
    const order: RuleCode[] = [
      'NOT_ACTIVE',
      'IS_OWNER',
      'MISSING_SKILL',
      'OVERLAP',
      'UNAVAILABLE',
      'MIN_REST',
      'DAILY_LIMIT',
      'WEEKLY_LIMIT',
    ];
    fc.assert(
      fc.property(scenarioArb, ({ ctx, shift }) => {
        const { eligible, failedRules } = checkEligibility(ctx, shift);
        expect(eligible).toBe(failedRules.length === 0);
        const positions = failedRules.map((r) => order.indexOf(r));
        expect(positions).toEqual([...new Set(positions)].sort((a, b) => a - b));
      }),
    );
  });

  it('OVERLAP and MIN_REST follow the gap to each other shift', () => {
    fc.assert(
      fc.property(scenarioArb, ({ ctx, shift }) => {
        const gaps = ctx.candidateShifts.map((s) => gapMin(s, shift));
        const rules = failedRulesOf(ctx, shift);
        expect(rules.includes('OVERLAP')).toBe(gaps.some((g) => g < 0));
        expect(rules.includes('MIN_REST')).toBe(gaps.some((g) => g >= 0 && g < ctx.org.minRestMin));
      }),
      BOUNDARY_RUNS,
    );
  });

  it('limits sum the shifts that start on the same local day and in the same ISO week', () => {
    fc.assert(
      fc.property(scenarioArb, ({ ctx, shift }) => {
        const tz = ctx.org.timezone;
        const day = (s: Interval) => local(s.startAt, tz).toISODate();
        const week = (s: Interval) =>
          `${local(s.startAt, tz).weekYear}-${local(s.startAt, tz).weekNumber}`;
        const sum = (same: (s: Interval) => boolean) =>
          [shift, ...ctx.candidateShifts.filter(same)].reduce((total, s) => total + minutes(s), 0);
        const daily = sum((s) => day(s) === day(shift));
        const weekly = sum((s) => week(s) === week(shift));
        const weeklyLimit = ctx.candidate.weeklyLimitMin ?? ctx.org.defaultWeeklyLimitMin;
        const rules = failedRulesOf(ctx, shift);
        expect(rules.includes('DAILY_LIMIT')).toBe(daily > ctx.org.maxDailyMin);
        expect(rules.includes('WEEKLY_LIMIT')).toBe(weekly > weeklyLimit);
      }),
      BOUNDARY_RUNS,
    );
  });

  it('the order of existing shifts does not matter', () => {
    const withShuffle = scenarioArb.chain((s) =>
      fc
        .shuffledSubarray(s.ctx.candidateShifts, { minLength: s.ctx.candidateShifts.length })
        .map((shuffled) => [s, shuffled] as const),
    );
    fc.assert(
      fc.property(withShuffle, ([{ ctx, shift }, shuffled]) => {
        expect(failedRulesOf({ ...ctx, candidateShifts: shuffled }, shift)).toEqual(
          failedRulesOf(ctx, shift),
        );
      }),
    );
  });

  it('the target itself in the candidate shifts changes nothing', () => {
    fc.assert(
      fc.property(scenarioArb, ({ ctx, shift }) => {
        const self = { id: shift.id, startAt: shift.startAt, endAt: shift.endAt };
        const withSelf = { ...ctx, candidateShifts: [...ctx.candidateShifts, self] };
        expect(failedRulesOf(withSelf, shift)).toEqual(failedRulesOf(ctx, shift));
      }),
    );
  });

  it('more shifts, more unavailability or fewer skills never fix a failed rule', () => {
    fc.assert(
      fc.property(scenarioArb, skillsArb, ({ ctx, shift, extra, away }, keep) => {
        const before = failedRulesOf(ctx, shift);
        const busier = {
          ...ctx,
          candidateShifts: [...ctx.candidateShifts, { ...extra, id: 'extra' }],
        };
        expect(isSubset(before, failedRulesOf(busier, shift))).toBe(true);
        const lessAvailable = { ...ctx, unavailability: [...ctx.unavailability, away] };
        expect(isSubset(before, failedRulesOf(lessAvailable, shift))).toBe(true);
        const skillIds = ctx.candidate.skillIds.filter((s) => keep.includes(s));
        const lessSkilled = { ...ctx, candidate: { ...ctx.candidate, skillIds } };
        expect(isSubset(before, failedRulesOf(lessSkilled, shift))).toBe(true);
      }),
    );
  });
});

describe('ranking properties', () => {
  it('total is the sum of its parts and each part stays in range', () => {
    fc.assert(
      fc.property(scoreInputArb, (input) => {
        const { total, breakdown } = scoreCandidate(input);
        expect(total).toBe(breakdown.preference + breakdown.headroom + breakdown.swapLoad);
        expect([0, 20, 40]).toContain(breakdown.preference);
        expect(breakdown.headroom).toBeGreaterThanOrEqual(0);
        expect(breakdown.headroom).toBeLessThanOrEqual(40);
        expect(breakdown.swapLoad).toBeGreaterThanOrEqual(0);
        expect(breakdown.swapLoad).toBeLessThanOrEqual(20);
      }),
    );
  });

  it('more hours, more swaps or a worse preference never raise the score', () => {
    const preferenceOrder: Record<Preference, number> = { AVOID: 0, NEUTRAL: 1, PREFERRED: 2 };
    fc.assert(
      fc.property(
        scoreInputArb,
        fc.nat(600),
        fc.nat(5),
        preferenceArb,
        (input, moreMin, moreSwaps, other) => {
          const total = scoreCandidate(input).total;
          const busier = { ...input, weeklyMinutesAfter: input.weeklyMinutesAfter + moreMin };
          expect(scoreCandidate(busier).total).toBeLessThanOrEqual(total);
          const moreSwapped = { ...input, swapsLast30Days: input.swapsLast30Days + moreSwaps };
          expect(scoreCandidate(moreSwapped).total).toBeLessThanOrEqual(total);
          if (preferenceOrder[other] <= preferenceOrder[input.preference]) {
            expect(scoreCandidate({ ...input, preference: other }).total).toBeLessThanOrEqual(
              total,
            );
          }
        },
      ),
    );
  });

  it('rankByScore returns the same items, scores descending, nulls last, ties by createdAt', () => {
    const itemArb = fc.record({
      createdAt: fc.integer({ min: 0, max: 10 }).map((d) => new Date(RANGE_START + d * 86_400_000)),
      score: fc.option(fc.record({ total: fc.integer({ min: 0, max: 5 }) }), { nil: null }),
    });
    fc.assert(
      fc.property(fc.array(itemArb, { maxLength: 12 }), (items) => {
        const copy = [...items];
        const ranked = rankByScore(items);
        expect(items).toEqual(copy);
        expect([...ranked].sort(byIdentity(items))).toEqual([...items].sort(byIdentity(items)));
        for (let i = 1; i < ranked.length; i++) {
          const [a, b] = [ranked[i - 1], ranked[i]];
          if (a.score === null) expect(b.score).toBeNull();
          if (a.score && b.score) {
            expect(a.score.total).toBeGreaterThanOrEqual(b.score.total);
            if (a.score.total === b.score.total) expect(a.createdAt <= b.createdAt).toBe(true);
          }
          if (!a.score && !b.score) expect(a.createdAt <= b.createdAt).toBe(true);
        }
      }),
    );
  });
});

describe('preference properties', () => {
  it('touched slots match stepping through the shift 15 minutes at a time', () => {
    fc.assert(
      fc.property(intervalArb, tzArb, (shift, tz) => {
        expect(touchedSlots(shift, tz)).toEqual(steppedSlots(shift, tz));
      }),
      BOUNDARY_RUNS,
    );
  });

  it('no entries give NEUTRAL; the same value for every weekday and slot is the result', () => {
    fc.assert(
      fc.property(intervalArb, tzArb, fc.constantFrom(...PREFERENCE_VALUES), (shift, tz, value) => {
        expect(preferenceForShift([], shift, tz)).toBe('NEUTRAL');
        const all = [0, 1, 2, 3, 4, 5, 6].flatMap((weekday) =>
          PREFERENCE_SLOTS.map((slot) => ({ weekday, slot, value })),
        );
        expect(preferenceForShift(all, shift, tz)).toBe(value);
      }),
    );
  });

  it('AVOID if any touched slot is AVOID, PREFERRED only if all are, else NEUTRAL', () => {
    fc.assert(
      fc.property(intervalArb, tzArb, entriesArb, (shift, tz, entries) => {
        const weekday = local(shift.startAt, tz).weekday - 1;
        const values = steppedSlots(shift, tz).map(
          (slot) =>
            entries.find((e) => e.weekday === weekday && e.slot === slot)?.value ?? 'NEUTRAL',
        );
        const expected = values.includes('AVOID')
          ? 'AVOID'
          : values.every((v) => v === 'PREFERRED')
            ? 'PREFERRED'
            : 'NEUTRAL';
        expect(preferenceForShift(entries, shift, tz)).toBe(expected);
      }),
      BOUNDARY_RUNS,
    );
  });
});
