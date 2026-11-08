# Direct Shift Trades Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two employees exchange assigned shifts: Anna proposes "my X for your Y", Ben accepts, a manager approves, and both schedules update in one transaction.

**Architecture:**
- New `trade_requests` table and a `trades` NestJS module (ADR-29). Offers stay unchanged; a shift never has an OPEN offer and an active trade at the same time.
- Eligibility reuses the pure `checkEligibility` on each person's _final_ schedule (`apps/api/src/matching/trade.ts`, already written).
- Approval locks trade → shifts → memberships, re-checks everything, swaps both assignees with version-guarded writes, audits and notifies — or rolls back entirely.
- Shift edits, shift deletes and member deactivation invalidate active trades in the same transaction.

**Tech Stack:** NestJS 11, Prisma 7 (adapter-pg), PostgreSQL 16, Zod 4 shared package, React + Vite + TanStack Query, Jest (API), Vitest (shared, web), Playwright.

**Spec:** `docs/sdd.md` (§12 eligibility, §18 concurrency, §23 notifications, §41 ADRs) plus the trade requirements below. ADR-02 ("no trades") is superseded for direct exchanges only by ADR-29 (Task 11).

## Global Constraints

**States** (`TradeStatus`): `PROPOSED → PENDING_MANAGER_APPROVAL → APPROVED`. Terminal: `DECLINED` (counterparty), `CANCELLED` (initiator withdraws, from PROPOSED or PENDING), `REJECTED` (manager), `EXPIRED`, `INVALIDATED`. Active = PROPOSED or PENDING_MANAGER_APPROVAL. Every other transition throws `INVALID_TRANSITION` (409).

**Resolution reasons** (`resolution_reason`): `DECLINED`, `WITHDRAWN`, `REJECTED`, `EXPIRED`, `SHIFT_CHANGED`, `SHIFT_DELETED`, `MEMBER_DEACTIVATED`, `RECHECK_FAILED`. Manager reject may add no free text (privacy).

**Error codes:** `TRADE_CONFLICT` 409 (either shift already has an open offer or an active trade), `TRADE_INELIGIBLE` 422 (`details: { initiator: RuleCode[], counterparty: RuleCode[] }`), `TRADE_EXPIRED` 409. Reuse `NOT_FOUND` 404 (foreign/malformed ids, other org), `FORBIDDEN` 403 (wrong person for the action), `VERSION_CONFLICT` 409, `SELF_APPROVAL_FORBIDDEN` 403.

**Rules**
- Propose: caller owns `myShiftId`; another ACTIVE member with a login owns `theirShiftId`; same org; both shifts not deleted; `now < expiresAt` where `expiresAt = min(startAt of both) − org.leadTimeMin`; no OPEN offer and no active trade on either shift (either side); `checkTrade` passes both sides.
- Eligibility is authoritative at propose, accept and approve. Approve re-checks under locks; on failure the trade becomes INVALIDATED (`RECHECK_FAILED`), is audited and notified, committed, then the request answers 422 `TRADE_INELIGIBLE`.
- Approve compares stored `initiatorShiftVersion`/`counterpartyShiftVersion` and current assignees with the live shifts; mismatch → INVALIDATED (`SHIFT_CHANGED`), committed, then 409 `TRADE_CONFLICT`.
- Self-approval: if the approver is the initiator or counterparty, allowed only when the org has exactly one ACTIVE MANAGER/ADMIN; else `SELF_APPROVAL_FORBIDDEN`. Audit metadata `selfApproved: true|false`.
- No auto-approval, ever. A trade failure never creates or reopens an offer: both people keep their shifts.
- Idempotency: proposing the same (myShift, theirShift) pair while it is already active returns the existing trade with 200 (new = 201). Accept/decline/cancel/approve/reject on a trade already in the requested end state by the same actor return 200 with the trade; anything else follows the transition table.

**Locks** (all `FOR UPDATE` in one statement per table, ordered by id, org-scoped): `trade_requests → invites → offers → shifts → memberships`. Any path that writes a shift or deactivates a member first locks the active trades touching it, then re-reads and retries (max 3, the existing RETRY pattern) if the set changed.

**Audit:** entity type `trade`. Actions: `trade.proposed`, `trade.accepted`, `trade.declined`, `trade.cancelled`, `trade.approved`, `trade.rejected`, `trade.expired`, `trade.invalidated`. `trade.approved` also writes one `shift.updated` per shift (before/after `assignedMembershipId`, `version`). Snapshots hold ids, status, version, times — no names.

**Notifications** (payload ids only; email for all TRADE_* types):

| Type | initiator | counterparty | managers |
| --- | --- | --- | --- |
| TRADE_PROPOSED | – | ✓ | – |
| TRADE_ACCEPTED | ✓ | – | ✓ |
| TRADE_DECLINED | ✓ | – | – |
| TRADE_CANCELLED | – | ✓ | ✓ if it was PENDING |
| TRADE_APPROVED / TRADE_REJECTED | ✓ | ✓ | – |
| TRADE_EXPIRED / TRADE_INVALIDATED | ✓ | ✓ | ✓ if it was PENDING |

The acting person is dropped (existing `notifyGroups` behaviour). Payload: `tradeId`, `initiatorMembershipId`, `counterpartyMembershipId`, `actorMembershipId`, `role`, `shiftStartAt/EndAt` (the shift the recipient gives; for managers the initiator's), `incomingShiftStartAt/EndAt`, `tradeReason` for INVALIDATED.

**API** (`/api/v1/orgs/:orgId/trades`, SessionGuard + OrgGuard):
- `GET ?scope=mine` (caller is initiator or counterparty, newest first, 50) · `GET ?scope=review` (MANAGER; active trades + `recheck`) · `GET /options?shiftId=` · `GET /:id` (parties + managers; others 404)
- `POST /` body `proposeTradeSchema` → 201/200
- `POST /:id/accept|decline` (counterparty) · `POST /:id/cancel` (initiator) · `POST /:id/approve|reject` (MANAGER) — body `tradeVersionSchema`

**Privacy:** no pay, tips, salary or free-text reasons stored or inferred. Options list shows only shift time, location, owner display name and reasons.

**Unchanged rules:** zero-setup Codespaces demo keeps working (seed tests green); give-away and open-shift flows unchanged; no German labour-law compliance claims in copy or docs; local API e2e uses `DATABASE_URL=postgresql://shiftswap:shiftswap@localhost:5433/shiftswap`; run `npm run build -w @shiftswap/shared` after shared edits; `npx prettier --check` on touched files before committing; English commits, no AI attribution, branch `feature/bashi-07.11.2026-direct-shift-trades`.

## Review Focus

1. Approve racing a shift edit or a deactivation → one wins, never a half-swap, no deadlock (Task 5, Task 7 concurrency tests).
2. Two managers approving the same trade at once → exactly one 200, one 409/200-idempotent, assignees swapped once (Task 5).
3. Overnight shift and DST-day shift as incoming shift → correct day/rest/limit maths (Task 1 unit tests, Task 5 e2e one overnight case).
4. A trade on a shift that is then offered as give-away (or vice versa) → `TRADE_CONFLICT`, never both (Task 4, Task 7).
5. Cross-org: ids from org B used in org A → 404 on every route (Task 4).

---

### Task 1: Foundations review (already written)

**Files (existing, uncommitted):** `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/20261107185347_trade_requests/migration.sql`, `packages/shared/src/{trades,errors,index,notifications,notifications.test,notification-text,notification-text.test}.ts`, `apps/api/src/matching/trade.ts`, `apps/api/src/matching/trade.spec.ts`.

**Produces:** `checkTradeSide(side: TradeSide): TradeSideCheck`, `checkTrade(a, b): { initiator, counterparty, ready }`, `rankTradeOptions(outgoing, options, tz)`, shared types `TradeDto`, `TradeReviewDto`, `TradeOptionDto`, `proposeTradeSchema`, `tradeVersionSchema`, `ACTIVE_TRADE_STATUSES`, `tradeReasonLabels`.

- [ ] Step 1: Add `TRADE_CONFLICT: 409`, `TRADE_INELIGIBLE: 422`, `TRADE_EXPIRED: 409` to `STATUS_BY_CODE` in `apps/api/src/common/domain-error.ts` (API typecheck fails without them).
- [ ] Step 2: Run `npm run build -w @shiftswap/shared && npm test -w @shiftswap/shared && npm run typecheck && (cd apps/api && npx jest src/matching)` — all pass.
- [ ] Step 3: Commit `feat(trades): trade_requests table, shared contracts and trade eligibility`.

### Task 2: Trade state, locks, views and API plumbing

**Files:** Create `apps/api/src/trades/{trade-state,trade-state.spec,trade-locks,trade-views}.ts`. Modify `apps/api/src/audit/audit.service.ts` (`AUDIT_ENTITY_TYPES` += `'trade'`), `apps/api/src/notifications/notification-names.ts` (FIELDS += `['initiator','initiatorMembershipId']`, `['counterparty','counterpartyMembershipId']`), the web audit entity filter if it lists types.

**Produces:**
- `assertTradeTransition(from: TradeStatus, to: TradeStatus): void` (throws `InvalidTransitionError`, same pattern as `offers/offer-state.ts`), `isActiveTrade(s)`.
- `lockTrade(tx, orgId, tradeId)` → row or 404; `lockActiveTradesOf(tx, orgId, shiftIds: string[])` and `lockActiveTradesOfMember(tx, orgId, membershipId)` → rows ordered by id.
- `toTradeDto(row, names)`, `tradeSnapshot(row)` (audit), `tradeInclude` (Prisma include for both shifts with skills).

- [ ] Step 1: Failing spec `trade-state.spec.ts`: every allowed transition passes; every pair outside the table throws; terminal states have no exits.
- [ ] Step 2: Implement; `npx jest src/trades` passes; typecheck passes.
- [ ] Step 3: Commit.

### Task 3: EligibilityLoader extensions

**Files:** Modify `apps/api/src/matching/eligibility-loader.ts`, `apps/api/test/eligibility-loader.e2e-spec.ts`.

**Produces:** `load(db, org, target, membershipIds?, opts?: { window?: Interval })` — `window` overrides the default `[week(target) − 1 day, + 1 day]`; `LoadedCandidate.preferences` (the stored weekly preference rows used by `preferenceForShift`). Still 4 queries.

- [ ] Step 1: Failing e2e: custom window includes a shift two weeks out; `preferences` returned and `preferenceForShift(c.preferences, shift, tz)` equals `c.preference` for the target.
- [ ] Step 2: Implement; full `eligibility-loader.e2e-spec.ts` passes (query-count test unchanged).
- [ ] Step 3: Commit.

### Task 4: Propose, accept, decline, cancel, read

**Files:** Create `apps/api/src/trades/{trades.service,trades.controller,trades.module,trade-notifications}.ts`, `apps/api/test/trades.e2e-spec.ts`. Modify `apps/api/src/app.module.ts`.

**Consumes:** Tasks 1–3. **Produces:** `TradesService.{propose, accept, decline, cancel, list, get}`; private `recheck(tx, org, trade): TradeCheck` (loads both contexts: initiator against counterparty's shift with initiator's shift removed, and vice versa).

- [ ] Step 1: Failing e2e (seed: org with Anna, Ben, Carla (no skill BAR), manager Max; org B):
  - propose → 201 PROPOSED, `expiresAt` = min start − lead time, audit `trade.proposed`, Ben gets TRADE_PROPOSED; same pair again → 200 same id.
  - propose own shift as `theirShiftId`, someone else's as `myShiftId`, a deleted shift, a shift inside the lead time (`TRADE_EXPIRED`), an org-B shift (404), a malformed id (404).
  - propose against Carla for a BAR shift → 422 `TRADE_INELIGIBLE` with `details.counterparty = ['MISSING_SKILL']`; UNAVAILABLE and OVERLAP cases on the initiator side.
  - open offer on either shift → `TRADE_CONFLICT`; second trade touching either shift on either side → `TRADE_CONFLICT`.
  - Ben accepts → PENDING, `counterpartyConsentedAt` set, Anna + Max notified; Anna cannot accept her own (403); stale version → 409; accept twice → 200.
  - Ben declines → DECLINED; Anna cancels a PROPOSED and a PENDING trade → CANCELLED (managers notified only for PENDING); nobody's shift assignment changes in any of these.
  - `GET` scopes: Anna and Ben see it in `mine`; Carla gets 404 on `GET /:id`; employee gets 403 on `scope=review`; org-B manager gets 404.
- [ ] Step 2: Implement service + controller (copy `offers.controller.ts` conventions: UUID regex → 404, `ZodBody`, `@Res({ passthrough: true })` for 201/200).
- [ ] Step 3: `npx jest --config test/jest-e2e.config.cjs --runInBand test/trades.e2e-spec.ts` passes; typecheck passes. Commit.

### Task 5: Approve and reject (atomic swap)

**Files:** Modify `trades.service.ts`, `trades.controller.ts`, `trades.e2e-spec.ts`.

**Produces:** `TradesService.{approve, reject}`.

- [ ] Step 1: Failing e2e:
  - approve → APPROVED, `resolvedBy/resolvedAt` set, X assigned to Ben and Y to Anna, both shift versions +1, audit `trade.approved` + two `shift.updated`, both people notified, Anna's and Ben's `GET /shifts?mine` reflect it.
  - reject → REJECTED, assignments unchanged, both notified.
  - approve while PROPOSED → 409 `INVALID_TRANSITION`; employee → 403.
  - Ben gets an unavailability over X after accepting → approve gives 422, trade INVALIDATED (`RECHECK_FAILED`), assignments unchanged, both notified. Same for a weekly-limit change.
  - an overnight incoming shift that breaks rest → 422 at propose.
  - self-approval: Max proposes with Ben; second manager exists → 403; only manager → 200 with `selfApproved: true`.
  - concurrency: two managers approve in parallel → one APPROVED, the other 200 (idempotent) or 409; shifts swapped exactly once.
  - rollback: `jest.spyOn(AuditService.prototype, 'record')` throws on `trade.approved` → 500, trade still PENDING, both shifts unchanged (versions too).
- [ ] Step 2: Implement: `lockTrade` → `lockShifts([x,y])` → `lockMembership` both (ordered) → state/version/assignee checks → `recheck` → `shift.updateMany({ where: { id, version }, data: { assignedMembershipId, version: { increment: 1 } } })` expecting count 1 each (else throw → rollback) → trade update → audit → notify.
- [ ] Step 3: Tests pass; commit.

### Task 6: Expiry

**Files:** Modify `trades.service.ts` (`expireIfDue(tx, trade, now)`, `expireDue(now): Promise<number>`), `apps/api/src/offers/expiry.scheduler.ts` (+ its spec) to also call `trades.expireDue`, `trades.module.ts`/`offers.module.ts` wiring, `trades.e2e-spec.ts`.

- [ ] Step 1: Failing tests: action on a trade past `expiresAt` → 409 `TRADE_EXPIRED` and the row is EXPIRED (lazy, committed); `expireDue` flips due active trades (`FOR UPDATE SKIP LOCKED`, like `offers.expireDue`), notifies, returns the count; scheduler spec asserts both are called.
- [ ] Step 2: Implement; tests pass; commit.

### Task 7: Lifecycle wiring (shift edits, deletes, offers, deactivation, retention)

**Files:** Create `apps/api/src/trades/trade-lifecycle.ts` (provided in `ShiftsModule`, like `OfferLifecycle`). Modify `shifts.service.ts` (`inShiftWriteTx` locks active trades first; `updateInTx` and `remove` call the lifecycle), `offers.service.ts` (`create`: active trade on the shift → `TRADE_CONFLICT`), `members/deactivation.service.ts` (lock member's active trades first; invalidate with `MEMBER_DEACTIVATED`), `retention/retention.service.ts` (delete trades referencing purged shifts before the shifts; `RetentionCounts.trades`). Tests in `trades.e2e-spec.ts`, `deactivation.e2e-spec.ts`, `retention.e2e-spec.ts`, `offers.e2e-spec.ts`.

**Produces:** `TradeLifecycle.{lockActiveTradesOf, activeTradesUnchanged, onShiftChanged(tx, org, before, after, actorId), onShiftDeleted, invalidateForMember}`. Invalidate on assignee, start/end or required-skill change; location-only edits keep the trade.

- [ ] Step 1: Failing tests: manager edits X's time after Ben accepted → trade INVALIDATED (`SHIFT_CHANGED`), both + managers notified, approve then → 409; location-only edit keeps it; deleting Y → `SHIFT_DELETED`; CSV import changing X's time invalidates too; deactivating Ben → `MEMBER_DEACTIVATED`, no offer is created for the trade; offering X while a trade is active → `TRADE_CONFLICT`; retention purges old shifts with trades without FK errors; existing offers/deactivation/retention suites still pass.
- [ ] Step 2: Implement; run full API e2e suite; commit.

### Task 8: Suggestions and manager review data

**Files:** Modify `trades.service.ts` (`options(org, shiftId)`, `list(scope='review')`), `trades.e2e-spec.ts`.

**Produces:**
- `GET /options?shiftId=X` → `TradeOptionDto[]`, max 8: other members' assigned, non-deleted shifts starting in `(now + leadTime, now + 14 days]`, no open offer, no active trade, owner active with login; both sides pass `checkTrade`; ranked by `rankTradeOptions`. Caller's context loaded once with a window covering all candidates (Task 3 `window`).
- `scope=review` → `TradeReviewDto[]` with `recheck` computed per trade (read-only, no state change).

- [ ] Step 1: Failing e2e: options exclude an ineligible colleague, a shift with an open offer, a shift already in a trade, a deactivated owner, org-B shifts; order is deterministic (smaller hour difference first); reasons contain no pay fields; review list marks a trade `ready: false` with failed rules after Ben adds unavailability.
- [ ] Step 2: Implement; tests pass; commit.

### Task 9: Web — employee flow

**Files:** Create `apps/web/src/features/trades/{api,TradeStatusBadge,ExchangeDialog,MyTradesPage,TradeDetailPage}.tsx` + tests. Modify `apps/web/src/router.tsx` (`me/trades`, `me/trades/:tradeId`), `features/org/OrgLayout.tsx` (myWork "My trades", lucide `ArrowLeftRight`), `features/shifts/MyShiftsPage.tsx` ("Exchange" button per future shift without an open offer/active trade), `lib/error-messages.ts` (3 new codes).

- [ ] Step 1: Failing Vitest: ExchangeDialog lists options with `tradeReasonLabels` text and proposes on click; MyTradesPage splits "Waiting for you" (counterparty, PROPOSED) with Accept/Decline and "Sent" with Withdraw; detail shows both shifts side by side and a status sentence; error messages map `TRADE_CONFLICT` / `TRADE_INELIGIBLE` / `TRADE_EXPIRED` to plain copy.
- [ ] Step 2: Implement mobile-first (single column < 640 px, buttons ≥ 44 px, labelled dialogs); `npm run typecheck && npm test -w web && npm run lint` pass; commit.

### Task 10: Web — manager inbox

**Files:** Modify `apps/web/src/features/review/OfferReviewPage.tsx` (or add `TradeReviewSection.tsx` rendered on it) + tests.

- [ ] Step 1: Failing Vitest: groups "Ready to approve" (`recheck.ready`), "Blocked" (failed rules named per person), "Waiting for employees" (PROPOSED), "Starting soon, uncovered" (existing open offers starting within 48 h); Approve/Reject are one click each with the version; no auto-approve control exists.
- [ ] Step 2: Implement; web tests + typecheck + lint pass; commit.

### Task 11: Journey, demo data and docs

**Files:** Create `e2e/tests/trade-flow.spec.ts`. Modify demo seed (one PROPOSED trade between two demo employees, relative to today) and `test/seed-demo.e2e-spec.ts`; `docs/sdd.md` §41 (ADR-29 row; ADR-02 row notes "superseded for direct exchanges by ADR-29") and §37 trades note; README feature list if it lists flows.

- [x] Step 1: Playwright: employee proposes from My shifts → second employee accepts in My trades → manager approves in Review → both My shifts pages show the swapped shifts; one notification checked.
- [x] Step 2: Seed + docs; run `npm run lint`, `npm run typecheck`, `npm test`, API e2e, Playwright; commit.

## Deviations from this plan (recorded at Task 11)

- **Test files.** Trade API e2e tests live in four new spec files instead of one `trades.e2e-spec.ts`: `test/trades.e2e-spec.ts` (propose/accept/decline/cancel/read, expiry), `test/trades-approval.e2e-spec.ts` (Task 5), `test/trades-lifecycle.e2e-spec.ts` (Task 7) and `test/trades-options.e2e-spec.ts` (Task 8). Lifecycle cases for offers, deactivation and retention stay in their existing suites.
- **`TradeLifecycle.onShiftChanged` takes flags.** The signature is `onShiftChanged(tx, orgId, shiftId, change: ShiftChange, actorId, opts)`, where `ShiftChange` (`shifts/shift-change.ts`) holds `assigneeChanged` / `timesOrSkillsChanged`. `ShiftsService.updateInTx` computes it once and passes it to both the offer and the trade lifecycle, instead of passing `before`/`after` rows. `lockActiveTradesOf` is not on the lifecycle; callers use `trade-locks.ts` directly.
- **`SHIFT_DELETED` reason kept.** A deleted shift invalidates its trades with its own reason code `SHIFT_DELETED`, not `SHIFT_CHANGED`, so the copy can say what happened.
- **Version re-sync for cosmetic edits.** A location/notes-only edit bumps the shift version but keeps the trade. Under the trade lock, the stored `*ShiftVersion` is advanced when it is exactly one behind; any other gap is left stale so approve sees the mismatch and invalidates. No new material-field snapshot columns. Documented in SDD §25 (trade situations table).
- **Expiry wiring.** Lazy expiry uses `runExpiring` / `expireOrFlagIfExpired` (not `expireIfDue`), and the scheduler moved into its own `ExpiryModule`.
- **Task 10 page title.** The review page heading is now "Review" (covers offers and exchanges); the nav label stays "Offer review". `e2e/tests/swap-flow.spec.ts` was updated to the new heading in Task 11.
- **Task 11 journey data.** The seeded PROPOSED trade is Lukas (S-1004, 17:00–23:00) ↔ Mia (S-1002, 13:00–19:00). The Playwright journey therefore swaps Mia's overnight S-1008 for Lukas's 18:00–23:00 shift (which he got in swap-flow), because people-flow later needs Mia's S-1002 unchanged.
- **Trade-flow relies on spec order.** `e2e/tests/trade-flow.spec.ts` runs after `swap-flow.spec.ts` in the `chromium` project (files run alphabetically with `workers: 1`; the file itself is `serial`): it needs Lukas to already hold Anna's former 18:00–23:00 give-away shift.
- **Web fix: options invalidation after propose (`useTrades.ts`).** After a successful propose, `useTradeMutation`'s `onSettled` refetched the options of the shift just proposed. A held shift's options answer 409, and react-query retried for ~7 s before the dialog could close (found by the Task 11 Playwright journey; unit tests disable retries). Options are now only marked stale after a success and refetched after a failure; regression test in `ExchangeDialog.test.tsx`.
