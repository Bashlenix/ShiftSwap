# Mutual Shift Matching (Step 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the existing exchange options list into ranked, explained, mutually scored recommendations with an opt-in "open to exchange" signal.

**Architecture:** Extend the existing `GET /orgs/:orgId/trades/options` endpoint; no second endpoint. A new pure module `matching/trade-score.ts` replaces the lexicographic `rankTradeOptions`; it only ever sees options that already passed `checkTrade`. Opt-in is one nullable column on `Shift` holding the membership that opted in, so it stops counting by itself when the shift changes owner.

**Tech Stack:** NestJS 11, Prisma (PostgreSQL), Zod, React + TanStack Query, Vitest, Jest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-15-mutual-shift-matching-design.md`

## Global Constraints

- Advisory only: no code path here creates, accepts or approves a trade. Proposing stays `POST /orgs/:orgId/trades`.
- Score never overrides eligibility: scoring input is the output of `checkTrade(...).ready === true`.
- Do not duplicate eligibility logic; reuse `checkTrade`, `EligibilityLoader.load`, `preferenceForShift`, `assertOwnShift`, `shiftHolds`.
- Do not reuse `scoreCandidate` (`matching/ranking.ts`, the give-away formula).
- Response never contains: score, coworker preference, unavailability, eligibility codes, other shifts.
- Inputs never include: swap history, popularity, performance, pay, tips.
- A `POTENTIAL` match is never worded as willing.
- No new dependencies, caches, workers, infrastructure, LLM.
- Tests use fixed dates (existing convention: `DateTime.fromISO(..., { zone: 'Europe/Berlin' })`).
- **No `git commit`, no `git push`** (user instruction). Tasks end at a green test run.
- Local API e2e needs `DATABASE_URL=…@localhost:5433/shiftswap`.

## Review Focus

1. Shift changes owner after opt-in (trade approved, manager reassigns): the old owner's opt-in must not label the new owner as interested. → Task 3 e2e.
2. Employee with no preferences at all: scoring must not crash and must rank on duration/interest/closeness. → Task 2 test.
3. Coworker's preference must not be inferable from reason codes (only from order, documented limit). → Task 4 e2e key check.
4. Proposing a suggestion that went stale (shift just offered/traded): clear error + Refresh, no assignment change. → Task 5 test.
5. Opt-in toggle on a shift the caller does not own, another org's shift, a deleted shift. → Task 3 e2e.

---

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `packages/shared/src/trades.ts` | modify | `TradeMatchType`, `TradeReasonCode`, new `TradeOptionDto`, `tradeReasonLabels`, `MATCH_TYPE_LABELS` |
| `packages/shared/src/shifts.ts` | modify | `ShiftDto.openToExchange`, `exchangeInterestSchema` |
| `apps/api/src/matching/trade-score.ts` | create | weights, `scoreTradeOption`, `rankTradeOptions` (new) |
| `apps/api/src/matching/trade.ts` | modify | remove old `tradeReasons` / `rankTradeOptions` / `TradeOptionInput` |
| `apps/api/src/matching/trade-options.ts` | modify | feed scorer, carry `ownerInterested` |
| `apps/api/prisma/schema.prisma` + migration | modify | `Shift.exchangeOpenByMembershipId` |
| `apps/api/src/shifts/*` | modify | `PUT :shiftId/exchange-interest`, DTO mapping |
| `apps/api/src/trades/trades.service.ts`, `trade-views.ts` | modify | select the column, map new DTO |
| `apps/web/src/features/trades/ExchangePicker.tsx`, `useTrades.ts` | modify | labels, top 3 + see more, refresh, empty state, toggle |
| `apps/web/src/features/shifts/ChangeShiftDialog.tsx` | modify | pass `onGiveAwayInstead` |
| `apps/api/src/seed/demo-data.ts` | modify | two demo shifts opted in |
| `docs/sdd.md` | modify | ADR-30, scoring, privacy limits |

---

### Task 1: Shared contracts

**Files:**
- Modify: `packages/shared/src/trades.ts`, `packages/shared/src/shifts.ts`
- Test: `packages/shared/src/trades.test.ts`, `packages/shared/src/shifts.test.ts`

**Interfaces — Produces:**

```ts
// trades.ts
export const TRADE_MATCH_TYPES = ['MUTUAL_INTEREST', 'POTENTIAL'] as const;
export type TradeMatchType = (typeof TRADE_MATCH_TYPES)[number];
export const MATCH_TYPE_LABELS: Record<TradeMatchType, string> = {
  MUTUAL_INTEREST: 'Mutually interested match',
  POTENTIAL: 'Potential match',
};
export const TRADE_REASON_CODES = [
  'COWORKER_INTERESTED', // owner opted this shift in
  'PREFERRED_TIME',      // caller's preference for the incoming shift is PREFERRED
  'BETTER_FIT',          // incoming ranks above the caller's outgoing shift, and is not PREFERRED
  'SAME_DURATION',       // durationDeltaMin === 0
  'SAME_DAY',
  'SCHEDULES_COMPATIBLE',// always present: both final schedules passed the rules
  'AVOID_TIME',          // caller's preference for the incoming shift is AVOID
] as const;
export type TradeReasonCode = (typeof TRADE_REASON_CODES)[number];
export interface TradeOptionDto {
  shift: TradeShiftDto;
  ownerMembershipId: string;
  ownerName: string;
  matchType: TradeMatchType;
  /** In TRADE_REASON_CODES order. Only about the caller and the two shifts, never the coworker's preferences. */
  reasons: TradeReasonCode[];
  /** Incoming minus outgoing scheduled minutes. Scheduled time only; breaks and pay are not modelled. */
  durationDeltaMin: number;
}
export function tradeReasonLabels(o: Pick<TradeOptionDto, 'reasons' | 'durationDeltaMin'>): string[];

// shifts.ts
export const exchangeInterestSchema = z.object({ open: z.boolean() });
export type ExchangeInterestInput = z.infer<typeof exchangeInterestSchema>;
// ShiftDto gains: openToExchange: boolean
```

`TradeOptionReasons` is deleted.

Exact copy for `tradeReasonLabels` (output order = code order, the duration line sits where `SAME_DURATION` would):

| Code / condition | Label |
|---|---|
| `COWORKER_INTERESTED` | `Coworker has expressed interest in exchanging` |
| `PREFERRED_TIME` | `Matches your preferred hours` |
| `BETTER_FIT` | `Fits your preferences better than your current shift` |
| `SAME_DURATION` | `Same scheduled duration` |
| `durationDeltaMin > 0` | `{n} h longer than your shift` |
| `durationDeltaMin < 0` | `{n} h shorter than your shift` |
| `SAME_DAY` | `Same day` |
| `SCHEDULES_COMPATIBLE` | `Both schedules are compatible` |
| `AVOID_TIME` | `In a time you prefer to avoid` |

`{n}` = whole number or one decimal, as the current implementation does.

- [ ] **Step 1: Replace the `tradeReasonLabels` tests** in `trades.test.ts`:

```ts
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
    '1.5 h longer than your shift',
    'Both schedules are compatible',
  ]);
  expect(tradeReasonLabels({ reasons: ['SCHEDULES_COMPATIBLE'], durationDeltaMin: -120 })[0]).toBe(
    '2 h shorter than your shift',
  );
});
it('puts the avoid warning last', () => {
  expect(
    tradeReasonLabels({ reasons: ['SCHEDULES_COMPATIBLE', 'AVOID_TIME'], durationDeltaMin: 0 }).at(-1),
  ).toBe('In a time you prefer to avoid');
});
it('never uses the word "willing" or a money word', () => {
  const all = tradeReasonLabels({ reasons: [...TRADE_REASON_CODES], durationDeltaMin: 30 }).join(' ');
  expect(all).not.toMatch(/willing|pay|earn|wage|tip/i);
});
```

Add to `shifts.test.ts`: `exchangeInterestSchema` accepts `{ open: true }`, rejects `{ open: 'yes' }` and `{}`.

- [ ] **Step 2:** `npm test -w @shiftswap/shared` → FAIL.
- [ ] **Step 3:** Implement the Produces block.
- [ ] **Step 4:** `npm test -w @shiftswap/shared && npm run build -w @shiftswap/shared` → PASS. (API and web will not typecheck until Tasks 2–5; expected.)

---

### Task 2: Mutual scoring engine

**Files:**
- Create: `apps/api/src/matching/trade-score.ts`, `apps/api/src/matching/trade-score.spec.ts`
- Modify: `apps/api/src/matching/trade.ts` (delete everything under the `suggestions` banner), `apps/api/src/matching/trade.spec.ts` (delete the `rankTradeOptions` describe), `apps/api/src/matching/trade-options.ts`, `apps/api/src/matching/trade-options.spec.ts`, `apps/api/src/matching/matching.properties.spec.ts` (only if it references the removed functions)

**Interfaces — Consumes:** `TradeMatchType`, `TradeReasonCode` (Task 1); `checkTrade`, `preferenceForShift`, `durationMin`, `localDateKey`.

**Produces:**

```ts
// trade-score.ts
export const TRADE_WEIGHTS = {
  /** Per side, for the shift they would receive. */
  incoming: { PREFERRED: 15, NEUTRAL: 8, AVOID: 0 },
  /** Per side, incoming vs. the shift they give up. */
  change: { better: 10, same: 5, worse: 0 },
  /** One side gets a better shift while the other lands in a time they avoid. */
  oneSidedPenalty: 15,
  durationMax: 25,
  /** Duration points reach 0 at this difference. */
  durationZeroAtMin: 240,
  coworkerInterested: 15,
  closenessMax: 10,
  /** Closeness points reach 0 at this distance between starts. */
  closenessZeroAtDays: 14,
} as const; // maximum total 100

export interface TradeScoreInput {
  outgoing: Interval;                       // caller's shift
  incoming: Interval & { id: string };      // coworker's shift
  mine:   { incoming: Preference; outgoing: Preference };
  theirs: { incoming: Preference; outgoing: Preference }; // theirs.incoming = their view of the caller's shift
  ownerInterested: boolean;
}
export interface TradeScore {
  total: number; // integer, >= 0
  breakdown: { mine: number; theirs: number; penalty: number; duration: number; interest: number; closeness: number };
  matchType: TradeMatchType;
  reasons: TradeReasonCode[];
  durationDeltaMin: number;
}
export function scoreTradeOption(input: TradeScoreInput, tz: string): TradeScore;
/** Score desc, then closest start to the outgoing shift, then incoming shift id asc. New array. */
export function rankTradeOptions<T extends TradeScoreInput>(options: T[], tz: string): (T & { score: TradeScore })[];
```

Formulas (the tests pin them):

- side = `incoming[pref.incoming]` + `change` where rank is AVOID 0 < NEUTRAL 1 < PREFERRED 2.
- penalty = `oneSidedPenalty` when (A's incoming rank > A's outgoing rank) and B's incoming is `AVOID`, for A/B either way round; applied at most once.
- duration = `Math.round(durationMax * Math.max(0, 1 - |deltaMin| / durationZeroAtMin))`.
- closeness = `Math.round(closenessMax * Math.max(0, 1 - |startDiffMs| / (closenessZeroAtDays * 86_400_000)))`.
- total = `Math.max(0, mine + theirs - penalty + duration + interest + closeness)`.
- `matchType` = `ownerInterested ? 'MUTUAL_INTEREST' : 'POTENTIAL'` (the caller's intent is the request itself).
- reasons per the Task 1 code comments; `SCHEDULES_COMPATIBLE` always.

`selectTradeOptions` (in `trade-options.ts`) keeps its signature except: `TradeOptionCandidate` gains `ownerInterested: boolean`, and the return type becomes `{ candidate: TradeOptionCandidate; score: TradeScore }[]`. It computes `mine.outgoing = preferenceForShift(me.preferences, mine, tz)`, `mine.incoming = preferenceForShift(me.preferences, shift, tz)`, `theirs.incoming = owner.preference`, `theirs.outgoing = preferenceForShift(owner.preferences, shift, tz)`. Limit stays 8.

- [ ] **Step 1: Write `trade-score.spec.ts`.** Fixed base: outgoing `2026-11-10T10:00–14:00` Berlin. Tests and assertions:

```ts
const base = { outgoing: MINE, incoming: iv('a', '2026-11-11T10:00', '2026-11-11T14:00'),
  mine: { incoming: 'NEUTRAL', outgoing: 'NEUTRAL' }, theirs: { incoming: 'NEUTRAL', outgoing: 'NEUTRAL' },
  ownerInterested: false } as const;

it('neutral, same duration, next day: 13 + 13 + 25 + 0 + 9 = 60', () => {
  const s = scoreTradeOption(base, TZ);
  expect(s.breakdown).toEqual({ mine: 13, theirs: 13, penalty: 0, duration: 25, interest: 0, closeness: 9 });
  expect(s.total).toBe(60);
  expect(s.matchType).toBe('POTENTIAL');
  expect(s.reasons).toEqual(['SAME_DURATION', 'SCHEDULES_COMPATIBLE']);
});
it('both sides move from AVOID to PREFERRED: 25 + 25', () => { /* mine & theirs = 25 each, reasons include PREFERRED_TIME, not BETTER_FIT */ });
it('BETTER_FIT when the caller moves AVOID -> NEUTRAL', () => { /* reasons contain BETTER_FIT, mine = 18 */ });
it('penalises a swap that helps me but puts the coworker in an avoided time', () => {
  const s = scoreTradeOption({ ...base, mine: { incoming: 'PREFERRED', outgoing: 'NEUTRAL' },
    theirs: { incoming: 'AVOID', outgoing: 'NEUTRAL' } }, TZ);
  expect(s.breakdown).toMatchObject({ mine: 25, theirs: 0, penalty: 15 });
  // and it scores below the all-neutral base
  expect(s.total).toBeLessThan(scoreTradeOption(base, TZ).total);
});
it('applies the penalty once when it holds both ways round', () => { /* penalty === 15 */ });
it('AVOID for me adds AVOID_TIME last and never PREFERRED_TIME', () => {});
it('duration: 2 h apart = 13 points, 4 h or more = 0', () => {});
it('coworker interest adds 15, MUTUAL_INTEREST and COWORKER_INTERESTED first', () => {});
it('same local day adds SAME_DAY; closeness is 10 at equal starts and 0 at 14 days', () => {});
it('handles members with no stored preferences (all NEUTRAL) without special cases', () => {});
it('never goes below 0', () => {});
it('maximum is 100', () => {});
it('rank: score desc, then closest start, then id, whatever the input order', () => {
  // three options with equal score: two at equal distance (ids 'b' < 'c'), one further away
  // expect order from every permutation of the input to be identical
});
it('preferences outweigh duration: a same-duration AVOID/AVOID option ranks below a 1 h-different PREFERRED/PREFERRED one', () => {});
it('interest does not beat a clearly conflicting swap: mutual + AVOID for both ranks below potential + PREFERRED for both', () => {});
```

- [ ] **Step 2:** `npm test -w @shiftswap/api -- trade-score` → FAIL (module missing).
- [ ] **Step 3:** Implement `trade-score.ts`; remove the old ranking from `trade.ts`; rewire `selectTradeOptions`.
- [ ] **Step 4: Update `trade-options.spec.ts`.** Keep the eligibility cases. Replace "orders by smaller hour difference first" with:

```ts
it('ranks a mutually preferred option above a closer-duration option the coworker avoids', () => {});
it('an opted-in shift outranks an otherwise identical one and is MUTUAL_INTEREST', () => {});
it('an ineligible opted-in, mutually preferred option is still dropped (score never overrides eligibility)', () => {});
it('returns [] when nothing is eligible', () => {});
```

  Then check the spec's matching list against `trade.spec.ts`. Already covered there: single valid match, missing skill, overlap, unavailable, rest, daily, weekly, cross-week, overnight, both DST dates, inactive. Add to `trade-options.spec.ts` only what is not: one test each for "different durations are both returned, closer one first when preferences are equal" and "DST night: `durationDeltaMin` uses real minutes (01:00–05:00 on 2026-03-29 is 180)".

- [ ] **Step 5:** `npm test -w @shiftswap/api` → PASS (typecheck of `trades.service.ts` / `trade-views.ts` is fixed in Task 4).

---

### Task 3: Opt-in column and endpoint

**Files:**
- Modify: `apps/api/prisma/schema.prisma`; create migration `apps/api/prisma/migrations/20261115120000_shift_exchange_interest/migration.sql`
- Modify: `apps/api/src/shifts/shift-mapper.ts`, `shifts.controller.ts`, `shifts.service.ts`
- Test: `apps/api/test/shifts.e2e-spec.ts`; `apps/api/test/tenancy-sweep.e2e-spec.ts` if it enumerates routes

**Interfaces — Produces:**

```prisma
// model Shift
/// Membership that marked this shift "open to exchange". Counts only while it equals
/// assignedMembershipId, so a change of owner drops the opt-in without any cleanup write.
exchangeOpenByMembershipId String?     @map("exchange_open_by_membership_id")
exchangeOpenBy             Membership? @relation("ShiftExchangeOpenBy", fields: [exchangeOpenByMembershipId], references: [id], onDelete: SetNull)
```

```ts
// shift-mapper.ts
export function isOpenToExchange(s: { assignedMembershipId: string | null; exchangeOpenByMembershipId: string | null }): boolean;
// toShiftDto sets openToExchange: isOpenToExchange(row)

// PUT /orgs/:orgId/shifts/:shiftId/exchange-interest   body: exchangeInterestSchema   -> 200 ShiftDto
// ShiftsService.setExchangeInterest(org: OrgContext, shiftId: string, open: boolean): Promise<ShiftDto>
```

Rules for the endpoint: any member (no `@MinAccess`); shift looked up with `organizationId: org.orgId, deletedAt: null`; missing → `NOT_FOUND`; not the caller's → `FORBIDDEN` (same shape as `assertOwnShift`, own message "You can only change this for your own shift"); writes only `exchangeOpenByMembershipId` (`org.membershipId` or `null`) via `updateMany`/`update` **without** bumping `Shift.version` (a version bump would invalidate active trades and break optimistic locking for managers); idempotent. No audit entry: it is not a schedule change.

- [ ] **Step 1: Add e2e tests** to `shifts.e2e-spec.ts`:

```ts
it('owner opts a shift in and out; version is unchanged; GET ?mine=true shows openToExchange', async () => {});
it('403 for a colleague’s shift, 404 for another org’s / deleted / malformed id, 400 for a bad body, 401 without a session', async () => {});
it('opt-in stops counting when a manager reassigns the shift, and does not return for the new owner', async () => {
  // owner PUT open:true -> manager PATCH assignedMembershipId = other -> GET shows openToExchange:false
});
```

- [ ] **Step 2:** `cd apps/api && npx prisma migrate dev --name shift_exchange_interest` against the dev DB (port 5433), rename the folder to the timestamp above if it differs only by time, `npx prisma generate`.
- [ ] **Step 3:** Implement mapper, service method, controller route.
- [ ] **Step 4:** `DATABASE_URL=…@localhost:5433/shiftswap npm run test:e2e -w @shiftswap/api -- shifts tenancy` → PASS.

---

### Task 4: Options endpoint returns scored recommendations

**Files:**
- Modify: `apps/api/src/trades/trades.service.ts` (`options`), `apps/api/src/trades/trade-views.ts` (`toTradeOptionDto`)
- Test: `apps/api/test/trades-options.e2e-spec.ts`, `apps/api/test/trades.e2e-spec.ts`

**Interfaces — Consumes:** `selectTradeOptions` → `{ candidate, score }[]` (Task 2); `isOpenToExchange` (Task 3).
**Produces:** `toTradeOptionDto(candidate: TradeOptionCandidate, score: TradeScore): TradeOptionDto` — copies `matchType`, `reasons`, `durationDeltaMin`; drops `total` and `breakdown`.

The candidate query already returns full `Shift` rows, so `exchangeOpenByMembershipId` arrives without a new query: set `ownerInterested: isOpenToExchange(r)`. Query count stays as documented in the method comment; update that comment's wording, not the number.

- [ ] **Step 1: Update / add e2e tests** in `trades-options.e2e-spec.ts`:

```ts
it('returns eligible colleague shifts ranked by mutual score', async () => {
  // Ben PREFERS my slot and I PREFER his; Cara's shift has equal duration but she AVOIDS my slot -> Ben first
});
it('labels an opted-in shift MUTUAL_INTEREST with COWORKER_INTERESTED, others POTENTIAL', async () => {});
it('opt-in by a previous owner does not count after reassignment', async () => {});
it('leaks nothing beyond the TradeOptionDto keys', async () => {
  expect(Object.keys(option).sort()).toEqual(
    ['durationDeltaMin', 'matchType', 'ownerMembershipId', 'ownerName', 'reasons', 'shift']);
  expect(Object.keys(option.shift).sort()).toEqual(['endAt', 'id', 'location', 'requiredSkillIds', 'startAt']);
  expect(JSON.stringify(body)).not.toMatch(/score|breakdown|preference|unavailab|failedRules|notes/i);
});
it('two identical requests return the same order', async () => {});
```

  Keep the existing exclusion, window, limit-8 and error tests; adjust the one asserting hour-difference order.

  In `trades.e2e-spec.ts` add one workflow test: take the first option from `/trades/options`, `POST /trades` with it → 201 `PROPOSED`, both shifts still with their owners; counterparty accept → `PENDING_MANAGER_APPROVAL`, still unchanged; manager approve → swapped. And one stale test: fetch options, the coworker offers that shift as a give-away, then `POST /trades` → 409 `TRADE_CONFLICT`, assignments unchanged.

- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm run typecheck -w @shiftswap/api && npm test -w @shiftswap/api && DATABASE_URL=… npm run test:e2e -w @shiftswap/api` → PASS (whole e2e suite: give-away and open-shift specs must be untouched and green).

---

### Task 5: Employee UI

**Files:**
- Modify: `apps/web/src/features/trades/ExchangePicker.tsx`, `useTrades.ts`, `test-fixtures.ts`, `apps/web/src/features/shifts/ChangeShiftDialog.tsx`
- Test: `ExchangePicker.test.tsx`, `apps/web/src/features/shifts/MyShiftsPage.test.tsx`

**Interfaces — Produces:**

```ts
// useTrades.ts
export function useExchangeInterest(shiftId: string): { mutation: UseMutationResult<ShiftDto, unknown, boolean>; error: string | null };
// PUT orgApi(org, `/shifts/${shiftId}/exchange-interest`) { open }; on settle invalidates ['shifts'] and ['trades', orgId, 'options'].

// ExchangePicker props
{ shift: Pick<ShiftDto, 'id' | 'startAt' | 'endAt' | 'location' | 'openToExchange'>;
  onProposed: (notice: string) => void; onBack: () => void; onGiveAwayInstead: () => void }
```

Behaviour and exact copy:

- List: heading "Suggested exchanges". Show the first `3`; a button `See {n} more` reveals the rest (focus moves to the first newly shown card). No button when ≤ 3.
- Each card: time, `{ownerName} · {location}`, duration via existing `shiftHours`, a match-type badge (`MATCH_TYPE_LABELS`), reason chips from `tradeReasonLabels(o)`. Badge uses the existing `Badge` component; `MUTUAL_INTEREST` accent, `POTENTIAL` neutral. No score anywhere.
- Review step: unchanged layout plus the match-type badge and a duration line under each side ("4 h scheduled"). For `POTENTIAL` add: "{ownerName} has not said they want to exchange. They can accept or decline." For `MUTUAL_INTEREST`: "{ownerName} marked this shift as open to exchange. They still have to accept." Primary button text becomes **Propose exchange**.
- Stale pick: the existing `onError → pick(null)` stays; next to the error show a `Refresh suggestions` button (`options.refetch()`), and the same button on the load-error state. The API's own message is shown via `errorMessage(err, { context: 'trade' })` for load errors instead of the fixed sentence.
- Empty state: title "No compatible exchanges right now"; text "No colleague's shift fits the scheduling rules for both of you. Nothing was changed and your shift is still selected."; buttons `Refresh suggestions` and `Give this shift away instead` (calls `onGiveAwayInstead`, which only navigates to the give-away explanation step; nothing is sent).
- Opt-in: below the list (and in the empty state) a labelled checkbox "Let colleagues see I'm open to exchanging this shift" with helper "They see it as a suggestion. Nothing changes until you both agree and a manager approves." Checked from `shift.openToExchange`; disabled while saving; error via `Feedback`.
- All new controls: min 44 px touch target (existing `size-11` / `Button` sizes), visible focus, no colour-only meaning (badge has text).

`ChangeShiftDialog` passes `onGiveAwayInstead={() => go('giveAway')}`.

- [ ] **Step 1: Update fixtures** (`option()` → `matchType: 'POTENTIAL', reasons: ['PREFERRED_TIME','SCHEDULES_COMPATIBLE'], durationDeltaMin: 60`) and write tests:

```ts
it('shows match type, duration and plain-language reasons, and no score or code', async () => {
  // expects 'Potential match', 'Matches your preferred hours', 'Both schedules are compatible'
  // expects no text matching /POTENTIAL|MUTUAL_INTEREST|SCHEDULES_COMPATIBLE|score/
});
it('labels an opted-in coworker as "Mutually interested match" with the interest reason', async () => {});
it('never calls a potential match willing', async () => { /* review step text has "has not said they want to exchange" */ });
it('shows 3 suggestions and reveals the rest with "See 2 more"', async () => {});
it('hides "See more" for 3 or fewer', async () => {});
it('review shows both shifts, both durations and the match type before anything is sent', async () => {});
it('"Propose exchange" posts myShiftId/theirShiftId to /trades', async () => {});
it('stale pick: 409 TRADE_CONFLICT returns to the list with the error and a working Refresh', async () => {});
it('load error offers Refresh and no suggestion', async () => {});
it('empty state keeps the shift, offers Refresh and "Give this shift away instead" without sending anything', async () => {
  // click -> onGiveAwayInstead called once, no POST made
});
it('opt-in checkbox reflects the shift and PUTs { open: true }', async () => {});
it('has no axe violations in list, review and empty states', async () => {}); // use the repo's existing a11y helper if one exists; otherwise assert roles/names
```

  In `MyShiftsPage.test.tsx`: from the empty exchange state, "Give this shift away instead" lands on the "Give this shift away" step and no offer request was sent.

- [ ] **Step 2:** `npm test -w @shiftswap/web -- ExchangePicker` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm run typecheck && npm run lint && npm test` (root) → PASS.

---

### Task 6: Demo data, browser check, SDD, final verification

**Files:**
- Modify: `apps/api/src/seed/demo-data.ts` (+ `demo-data.spec.ts`, `apps/api/test/seed-demo.e2e-spec.ts` if they pin shift fields), `e2e/tests/trade-flow.spec.ts`, `docs/sdd.md`

- [ ] **Step 1: Seed.** Opt in two demo shifts owned by different employees so Mia's exchange dialog shows at least one "Mutually interested match" and one "Potential match". Keep `DEMO_ACCOUNTS.md` in sync if `demo-accounts-doc.spec.ts` requires it.
- [ ] **Step 2: Playwright.** In `trade-flow.spec.ts` (375 px): after opening the exchange step, assert a match-type label and at least one reason chip are visible, the chosen card passes `expectTouchTarget`, and the button is "Propose exchange". Keep the rest of the journey; fix renamed button text in `unified-journey.spec.ts` if used there.
- [ ] **Step 3: Run the stack and the browser tests.** `docker compose up -d --build`, reseed, `npx playwright test -c e2e`. Record real output.
- [ ] **Step 4: Employee-perspective pass** in the running app at 375 px as Mia: is the top suggestion understandable without explanation, does every error offer a way forward, is nothing cut off? Fix obvious issues; re-run Task 5 tests.
- [ ] **Step 5: SDD.** Add ADR-30 "Mutual exchange recommendations" and update: the trades section (endpoint contract, `matchType`, reason codes), data model (`exchange_open_by_membership_id`), a "Scoring" subsection with the `TRADE_WEIGHTS` table, tie-break and two worked examples, a "Privacy limits" subsection (what is returned; order can hint at a coworker's preference; all eligible shifts remain discoverable, opt-in only labels), and a clearly separated "Not implemented" list (income-aware and routine-aware matching, desired-alternative wishes, location scoring, multi-person chains). Correct any existing sentence the code no longer matches (e.g. "no API was added" in the UI section).
- [ ] **Step 6: Final verification**, each run fresh and its output kept for the report:

```bash
npm run lint
npm run typecheck
npm test
DATABASE_URL=…@localhost:5433/shiftswap npm run test:e2e -w @shiftswap/api
npx playwright test -c e2e
git status --short   # nothing committed
```
