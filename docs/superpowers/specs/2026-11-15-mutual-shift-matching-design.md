# Step 3: Intelligent mutual shift matching — short design

Approved by Bashi on 2026-11-15.

## Intent

When an employee picks "Exchange this shift", show a small ranked, explained list of two-person
swaps so they do not search by hand. Advisory only: a suggestion never creates, accepts or
approves a trade. Proposals go through the existing trade flow (counterparty consent, then
manager approval).

## What exists (verified in the repo)

- `GET /orgs/:orgId/trades/options?shiftId=` returns at most 8 swaps. Both final schedules are
  validated by `checkTrade` (`matching/trade.ts`); one bulk `EligibilityLoader.load`, no N+1.
- `ExchangePicker` does pick → review → send through `POST /orgs/:orgId/trades`.
- Ranking is lexicographic (`rankTradeOptions`): hour difference first, preferences as tie-break.
- No opt-in flag, no match-type label, no "see more", no stale-pick refresh.

## Goals

- Mutual preference scoring with documented weights; preferences outweigh duration.
- Per-shift opt-in `openToExchange`; results labelled `MUTUAL_INTEREST` or `POTENTIAL`.
- Structured reason codes; the frontend turns them into plain language.
- Top 3 + "See more", stale-pick recovery, empty state that keeps manual paths open.

## Non-goals / anti-goals

- No auto-created, auto-accepted or auto-approved trades.
- Score never overrides eligibility: scoring only sees options `checkTrade` passed.
- No popularity, performance, swap history, pay, or inferred profiles as inputs.
- No raw scores, eligibility codes, coworker preferences, unavailability or schedules in the response.
- A `POTENTIAL` match is never described as willing.
- No caches, workers, new infrastructure, or LLM.

## Approaches

1. **Extend the existing options endpoint (picked).** Same route, auth, org scoping and bulk
   load; swap the ranking for a weighted score and add fields to the DTO. Smallest change, one
   source of truth.
2. A second `/trades/recommendations` endpoint. Rejected: duplicates candidate loading and
   eligibility wiring, and leaves two lists that can disagree.
3. Client-side scoring. Rejected: would need coworkers' preferences in the browser.

## Design

- **Schema:** `Shift.exchangeOpenByMembershipId` (nullable FK to `memberships`) + migration,
  instead of a plain boolean. The owner toggles it; it stores who opted in and counts only while
  that member owns the shift. It is never cleared, so it revives if the shift returns to them
  (A → B → A) and survives a manager moving the shift's time.
- **Scoring (`matching/trade-score.ts`, pure):** 0–100.
  - Mutual preference, 50: each side up to 25 — their preference for the incoming shift plus
    whether it improves on the outgoing one.
  - Duration similarity, 25: full at equal scheduled minutes, falling linearly to 0.
  - Coworker opted in, 15.
  - Date closeness, 10.
  - One-sided penalty: one side improves while the other lands in AVOID.
  - Ties: closest start, then shift id.
- **DTO:** adds `matchType` and reason codes. Never the score or the coworker's preference.
- **Discovery:** unchanged (every eligible shift is visible, as today); the flag labels and boosts.
- **UI:** top 3 + "See more", match-type label, reasons, review step, "Propose exchange", stale
  error with Refresh, give-away link in the empty state (never auto-converted).
- **Stale data:** computed per request; propose/accept/approve keep their authoritative rechecks.

## Left to the builder

Exact weight constants, toggle placement in the "Change this shift" dialog, copy wording.
