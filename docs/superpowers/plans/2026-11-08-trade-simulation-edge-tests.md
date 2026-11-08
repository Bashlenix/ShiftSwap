# Trade simulation edge tests — plan

Spec: none separate. Source is the Step 1 brief ("Codebase-Verified Trading Foundation") and the Phase A inspection of 2026-11-08: trading (ADR-29) is already implemented and merged (PR #31); this plan only closes test gaps and records verification.

## Global Constraints

- Tests and docs only. Do not change production code in `apps/api/src/matching/*.ts` (non-spec), `apps/api/src/trades/`, or `apps/web/src/features/trades/ExchangeDialog.tsx`. If a new test reveals a real defect, stop and report it — do not fix production code.
- Preserve existing policy semantics: overnight shifts count toward the local day/week they START in; weeks are Monday 00:00 to Monday 00:00 Europe/Berlin; overlap is half-open (back-to-back is not OVERLAP, but is MIN_REST when the gap is under `minRestMin`).
- Pure unit tests, no database. Reuse the existing fixture helpers in the file (`at`, `sh`, `target`, `org`, `person`, `ctx`, `annaSide`, `benSide`); do not add new helper modules.
- Every new test asserts exact `failedRules` arrays (or exact `eligible`/`ready` booleans), not just truthiness.
- Commit messages: English, Conventional Commits, no Claude/Anthropic attribution or Co-authored-by trailer.

## Task 1: Trade-level edge-case unit tests

File: `apps/api/src/matching/trade.spec.ts` (add tests inside the existing `describe('checkTrade', …)` block).

Add these tests:

1. **Cross-week exchange.** Anna's outgoing shift is in ISO week A (e.g. Fri 2026-11-13 17:00–23:00), Ben's is in the next week (e.g. Mon 2026-11-16 09:00–15:00). Each person also keeps other shifts in both weeks. Choose a weekly limit so that: (a) with correct accounting both sides pass — Anna's week-of-incoming total excludes her outgoing shift's week, Ben likewise; (b) a variant where one person's incoming week is already near the limit fails `WEEKLY_LIMIT` on exactly that side only (`initiator`/`counterparty` checked separately, `ready: false`). Comment the minute arithmetic.
2. **MIN_REST before the incoming shift.** A kept shift ending less than `minRestMin` (660 min) before the incoming shift starts → `['MIN_REST']`. (The existing test covers rest after.)
3. **Autumn DST (25 Oct 2026, clocks go 03:00 → 02:00).** An incoming overnight shift Sat 2026-10-24 22:00 → Sun 2026-10-25 06:00 local is 9 real hours (540 min). With `maxDailyMin: 540` it passes; with `maxDailyMin: 480` it fails `['DAILY_LIMIT']`. Outgoing shift is in a different week so it does not affect the daily total.
4. **Adjacent, non-overlapping.** Incoming shift starts exactly when a kept shift ends, with `minRestMin: 0` → eligible (no OVERLAP). Same layout with the default `minRestMin` → `['MIN_REST']` only, not OVERLAP.

Verify: `npx jest src/matching/trade.spec.ts` from `apps/api` passes; then `npm test` in `apps/api` passes; `npm run lint` and `npm run typecheck` at repo root pass.

Commit message: `test(matching): cover cross-week, rest-before, autumn DST and adjacent trade cases`

## Task 2: Fix time-of-day flakiness in ExchangeDialog test

File: `apps/web/src/features/trades/ExchangeDialog.test.tsx` (and, only if necessary, `apps/web/src/features/trades/test-fixtures.ts`).

Problem: fixtures build shifts relative to `Date.now()`. When the test runs in the evening, a shift crosses local midnight and `formatShiftTime` appends ` (+1)` to the label (`"Propose exchange with Ben, Thu 12 Nov, 20:23–01:23 (+1)"`), which `PROPOSE_BEN = /^Propose exchange with Ben, .*\d{2}:\d{2}–\d{2}:\d{2}$/` rejects. 3 tests fail deterministically at those hours.

Fix: make the test independent of wall-clock time of day. Preferred: relax `PROPOSE_BEN` to accept an optional ` (+1)` suffix (`/^Propose exchange with Ben, .*\d{2}:\d{2}–\d{2}:\d{2}( \(\+1\))?$/`) so the assertion still checks the label carries the shift time. Do not change `ExchangeDialog.tsx` or `formatShiftTime`. Check the other test files in `apps/web/src/features/trades/` for the same regex pattern on labels built from `test-fixtures.ts` and apply the same fix there if present.

Verify: first run `npx vitest run src/features/trades/ExchangeDialog.test.tsx` from `apps/web` BEFORE the change and record that the 3 tests fail (if they pass because of the current hour, note the hour and say so). Then apply the fix and run it again: all 7 pass. Then `npm test` in `apps/web` passes in full.

Commit message: `test(web): make exchange dialog labels pass at any time of day`

## Task 3: Record verified status in the SDD

File: `docs/sdd.md`.

Add a short "Verification (2026-11-08)" note under the ADR-29 / trading content (find it via `grep -n "ADR-29\|trade" docs/sdd.md`; place it in §18 Matching / Eligibility Algorithm where the trade check is described, or the nearest trade subsection). Content, concise:

- Trade eligibility = `checkTradeSide` in `apps/api/src/matching/trade.ts`: removes the outgoing shift from the person's schedule, then runs the unchanged `checkEligibility` on the incoming shift; `checkTrade` evaluates both sides independently and returns `{ initiator, counterparty, ready }`. Pure, no DB writes.
- Loader `opts.window` (`eligibility-loader.ts`) widens the shift/unavailability window to every week touched, ±1 day.
- Policy semantics as listed in Global Constraints; these are company hour rules, not a guarantee of German labour-law compliance.
- Test evidence: `trade.spec.ts`, `eligibility.spec.ts`, `matching.properties.spec.ts`, and `test/trades*.e2e-spec.ts`, `test/eligibility-loader.e2e-spec.ts`.

Do not describe anything as implemented that is not; do not restructure other sections. Docs-only commit.

Commit message: `docs(sdd): record verified trade eligibility semantics`
