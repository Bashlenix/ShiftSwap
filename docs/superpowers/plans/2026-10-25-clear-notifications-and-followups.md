# Clear Notifications, Better Emails and Follow-ups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Notifications and emails name the people involved ("Lukas accepted Anna's offer for …"). Each notification gets its own "Mark as read" button. Emails get a clean branded layout. The deferred minor follow-ups from Plans 4–5 ship too.

**Architecture:**
- Notification payloads keep storing IDs only (SDD §23): the actor, the offer owner, the selected member and the subject member.
- Names are looked up from the org's current memberships when notifications are listed (API) and when emails are sent (dispatcher). An anonymised account therefore shows as "Deleted user" everywhere, without rewriting old rows.
- One shared `notificationText(n, timezone, viewer)` produces the copy for both the in-app list and emails.
- One `renderEmail` layout serves both notification and invite emails.

**Tech Stack:**
- API: NestJS 11, Prisma 7, nodemailer → Mailpit.
- Web: React + Vite, TanStack Query, Vitest.
- Shared: Zod 4.
- E2E: Playwright.

**Spec:** `docs/sdd.md` §23 (notifications: recipients, in-app and email, plain accessible HTML plus text, deep link), §27 (privacy, anonymisation), §31 (logs IDs only), §33 (accessibility).

## Global Constraints

**Payload privacy**
- Payload privacy is unchanged: rows store IDs, `shiftStartAt`/`shiftEndAt`, `kind`, `role` and `reason` only. Never store a name or email in a notification row.
- New optional payload ID fields: `actorMembershipId`, `ownerMembershipId`, `selectedMembershipId`, `subjectMembershipId`.

**Names**
- A name is the membership's current `displayName` in the org. A deleted account's name is already "Deleted user" (Plan 4 anonymisation).
- When an ID is missing (older rows) or unknown, use the generic fallback copy below. Never print a raw ID.

**Copy**
- The copy is exact, as in the table below.
- `{time}` comes from `formatShiftTime`.
- The viewer's own role picks "you" or "your" forms.
- The text ends with a period. The email subject is `"{orgName}: {text without the final period}"`.

**Emails**
- Every email has HTML plus a plain-text alternative.
- HTML layout:
  - table-based, at most 600 px wide, with inline styles only;
  - `<html lang="en">`, a `<title>`, a hidden preheader and `<meta name="color-scheme" content="light">`;
  - no images or external assets;
  - text contrast ≥ 4.5:1;
  - a bulletproof CTA button (a table cell holding a link) with visible link text.
- Every interpolated value is escaped.

**Unchanged rules**
- Logs hold IDs only.
- Email is sent only after commit, at most once.
- WCAG 2.2 AA.
- Error body `{error:{code,message,details}}`.
- Lock order: advisory email → invites → offers → shifts → memberships → skills.
- No local Docker image builds; never weaken TLS.
- Git: Bashlenix identity, gh with `GH_TOKEN=$(gh auth token -u Bashlenix)`, never `gh auth switch`, English commits with no attribution.
- Run `npx prettier --check` on touched files before committing.
- Local API e2e uses `DATABASE_URL=postgresql://shiftswap:shiftswap@localhost:5433/shiftswap`.

### Copy table

`{actor}`, `{owner}`, `{selected}` and `{subject}` are display names. A row whose name is missing falls back to the last column.

**OFFER_CREATED**

| Viewer role | Text | Fallback |
|---|---|---|
| eligible (GIVE_AWAY) | `{owner} is offering their shift {time}.` | `New shift available: {time}.` |
| eligible (OPEN_SHIFT) | `New open shift: {time}.` | (same) |
| manager | `{owner} offered their shift {time}.` | `A shift was offered: {time}.` |

**ACCEPTANCE_RECEIVED**

| Viewer role | Text | Fallback |
|---|---|---|
| owner | `{actor} accepted your offer for {time}.` | `Someone accepted your offer for {time}.` |
| manager | `{actor} accepted {owner}'s offer for {time}.` | `Someone accepted the offer for {time}.` |

**OFFER_APPROVED**

| Viewer role | Text | Fallback |
|---|---|---|
| selected | `{actor} approved you for {owner}'s shift {time}.` | `You got the shift {time}.` |
| owner | `{actor} approved {selected} to take your shift {time}.` | `Your offer for {time} was approved.` |
| notSelected | `{owner}'s shift {time} went to {selected}.` | `The shift {time} went to someone else.` |

**OFFER_REJECTED**

| Viewer role | Text | Fallback |
|---|---|---|
| owner | `{actor} rejected your offer for {time}. You keep the shift.` | `Your offer for {time} was rejected.` |
| candidate | `{actor} rejected {owner}'s offer for {time}.` | `The offer for {time} was rejected.` |

**OFFER_EXPIRED**

| Viewer role | Text | Fallback |
|---|---|---|
| owner | `Your offer for {time} expired. You keep the shift.` | (same) |
| manager, GIVE_AWAY | `{owner}'s offer for {time} expired without a taker.` | `The offer for {time} expired.` |
| manager, OPEN_SHIFT | `The open shift {time} expired unfilled.` | (same) |

**ACCEPTANCE_INVALIDATED**

| Case | Text | Fallback |
|---|---|---|
| `reason` OWNER_DEACTIVATED | `{owner}'s offer for {time} was cancelled. Check open shifts if you still want it.` | `The offer for {time} was cancelled. Check open shifts if you still want it.` |
| otherwise | `{owner}'s shift {time} changed. Accept again if you still want it.` | `The shift {time} changed. Accept again if you still want it.` |

**OPEN_SHIFT_FILLED**

| Viewer role | Text | Fallback |
|---|---|---|
| manager | `{actor} claimed the open shift {time}.` | `The open shift {time} was filled.` |
| selected | `You claimed the open shift {time}.` | (same) |

**MEMBER_DEACTIVATED**

| Viewer role | Text | Fallback |
|---|---|---|
| manager | `{actor} deactivated {subject}. Their future shifts were reposted as open shifts.` | `A member was deactivated. Their future shifts were reposted as open shifts.` |

If any placeholder in the chosen text has no name, the whole fallback is used. Never mix the two forms.

## Review Focus

1. **Deleted or renamed people.** A notification about someone whose account was later deleted shows "Deleted user", and a renamed member shows the new name. Old rows without IDs show the fallback. Owner: Task 1 test.
2. **Names in another org.** A user in two orgs sees each org's own `displayName` (resolved per org, never across orgs). Owner: Task 1 test.
3. **Mark as read races the 60 s poll.** After clicking "Mark as read" on one item, the unread badge drops by exactly one and the item stays visible as read. A failed request restores it and shows an error. Owner: Task 2 test.
4. **HTML injection through names.** A display name like `<img src=x onerror=alert(1)>` renders as text in the app and is escaped in the email's HTML, subject and preheader. Owner: Task 3 test (email); Task 2 test (web).
5. **Email in clients without CSS support.** The plain-text part carries the full message and the link, and the HTML reads correctly with styles stripped. Owner: Task 3 test.

---

### Task 1: Notification people IDs and resolved names (API + shared)

**Files:**
- Modify: `packages/shared/src/notifications.ts` (payload fields; `NotificationDto.names`)
- Modify: `apps/api/src/offers/offer-notifications.ts`: `offerPayload` adds `ownerMembershipId` from `offer.originalOwnerMembershipId` when present. Widen its parameter type.
- Modify: `apps/api/src/notifications/notifications.service.ts`:
  - `write` adds `actorMembershipId` to every stored payload when the actor is not null;
  - `list` resolves names.
- Modify the call sites that need extra IDs:
  - `offers.service.ts`: OFFER_APPROVED gets `selectedMembershipId: acceptance.membershipId`;
  - `deactivation.service.ts`: MEMBER_DEACTIVATED gets `subjectMembershipId`;
  - the `notifyCreated` / `notifyAcceptance` / `notifyExpired` / lifecycle sites only need `offerPayload`'s owner.
- Test: `apps/api/test/notifications.e2e-spec.ts`, `packages/shared/src/notifications.test.ts`

**Interfaces:**
- Produces (shared):
  - `NotificationPayload` gains `actorMembershipId?`, `ownerMembershipId?`, `selectedMembershipId?` and `subjectMembershipId?` (all `string`).
  - `NotificationNames = { actor?: string; owner?: string; selected?: string; subject?: string }`
  - `NotificationDto` gains `names: NotificationNames`.
- Produces (api): `resolveNames(db, orgId, payloads: NotificationPayload[]): Promise<Map<string, string>>`. It returns membershipId → displayName in one query, scoped to `orgId`. `notification-names.ts` exports it so that Task 3's dispatcher reuses it.

- [ ] **Step 1: Write failing e2e tests.**
  - After an accept, the owner's notification has `payload.actorMembershipId = <acceptor>`, `payload.ownerMembershipId = <owner>` and `names = { actor: 'Lukas Wolf', owner: 'Anna Schmidt' }`.
  - After an approve, the notSelected row has `names.selected`.
  - After a deactivation, the MEMBER_DEACTIVATED row has `names.actor` and `names.subject`.
  - Review Focus 1: rename the actor after the event, then list → the new name. Delete the actor's account (`DELETE /me`) → `"Deleted user"`. A row inserted with `{}` IDs → `names: {}`.
  - Review Focus 2: two orgs give the same user different `displayName`s, and each org's list shows its own name. An ID from another org never resolves.
  - No name or email is ever written to `notifications.payload`. Read the raw rows and assert the keys ⊆ the allowed set.
- [ ] **Step 2: Implement.** Run `npm run test:e2e -w apps/api -- notifications notification-email offers deactivation`, then prettier. Commit `feat(api): record who acted on notifications and resolve their names`.

### Task 2: Named copy in the app and per-item "Mark as read"

**Files:**
- Modify: `packages/shared/src/notification-text.ts`. The new signature is `notificationText(n: Pick<NotificationDto,'type'|'payload'> & { names?: NotificationNames }, timezone: string): string`. It implements the copy table exactly. The viewer form comes from `payload.role`.
- Modify: `packages/shared/src/notification-text.test.ts`: one test per row of the copy table (text and fallback). The old expectations change to the new copy.
- Modify: `apps/web/src/features/notifications/NotificationsPage.tsx` and its test. Use `apps/web/src/features/notifications/useUnreadCount.ts` for invalidation.

**UI:**
- Each unread item gets a `Button variant="outline" size="sm"` labelled "Mark as read". Its accessible name includes the item: `aria-label="Mark as read: {text}"`.
- Read items show no button. The existing "Mark all as read" stays.
- Clicking sends `POST .../notifications/read {ids:[id]}` and marks the item read optimistically (style plus `aria-live` status "Marked as read."). It then invalidates the list and the unread-count queries.
- On failure: revert, and show `errorMessage` in the existing alert region.
- A ref guard prevents double submits per item.

- [ ] **Step 1: Write failing tests.**
  - The shared copy table: every row, plus mixed-missing-name → full fallback.
  - Web:
    - an unread item shows the button and a read item does not;
    - a click sends exactly `{ids:[thatId]}`;
    - the badge text drops by one after the refetch (Review Focus 3);
    - failure reverts and shows the error;
    - a name `<img src=x onerror=alert(1)>` renders as literal text (Review Focus 4);
    - "Mark all as read" still works.
- [ ] **Step 2: Implement.** Run `npm test -w packages/shared -w apps/web`, root eslint and prettier. Commit `feat: name people in notifications and mark single notifications read`.

### Task 3: Branded email layout, named email copy, invite email

**Files:**
- Create: `apps/api/src/mail/email-layout.ts` and `email-layout.spec.ts`
- Modify: `apps/api/src/notifications/notification-mail.ts` (use the layout; take `names`), `apps/api/src/notifications/notification-mailer.ts` (resolve names via Task 1's `resolveNames` per batch), `apps/api/src/members/invite-mail.ts` (use the layout)
- Test: `notification-mail.spec.ts`, `invite-mail` spec, `apps/api/test/notification-email.e2e-spec.ts`

**Interfaces:**
- `renderEmail(input: { title: string; preheader: string; heading: string; paragraphs: string[]; cta: { label: string; url: string }; footer: string }): { html: string; text: string }`.
  - `paragraphs` are plain strings, and the function escapes everything.
  - The text part is `heading`, a blank line, the paragraphs, `{cta.label}: {cta.url}`, a blank line and `footer`.

**Design:**
- Page background `#f1f5f9`. A white card with a `#e2e8f0` 1 px border and 12 px radius, 32 px padding.
- Header row: a "ShiftSwap" wordmark in `#4338ca`, bold 20 px. System font stack.
- Heading `#0f172a` 20 px; body `#334155` 16 px / 24 px line height.
- CTA: background `#4338ca`, white bold text, 12 px × 20 px padding, 8 px radius.
- Footer `#64748b` 13 px.
- All colours meet 4.5:1 on their background.

**Content:**
- **Notification email:**
  - heading = the named text;
  - paragraph 1 = `"Shift: {time} ({orgName})"`;
  - CTA "Open ShiftSwap" → deep link;
  - footer `"You get this email because you are a member of {orgName} on ShiftSwap."`;
  - preheader = the text;
  - subject per Global Constraints.
- **Invite email:**
  - heading `"Join {orgName} on ShiftSwap"`;
  - paragraph `"You have been invited to join {orgName}."`;
  - CTA "Accept the invitation";
  - paragraph `"This link expires on {date}."`;
  - footer `"If you did not expect this invitation, you can ignore this email."`;
  - subject unchanged: `You're invited to {orgName} on ShiftSwap`.

- [ ] **Step 1: Write failing tests.**
  - `renderEmail`:
    - `lang="en"`, `<title>`, the hidden preheader, `color-scheme`, `max-width:600px`, a CTA link with visible label text;
    - no `<img`, `<script` or `http` outside the CTA URL;
    - every input escaped, including a `<img onerror>` name in the heading, subject and preheader (Review Focus 4).
  - The text part contains the full message and the URL (Review Focus 5).
  - The notification email for ACCEPTANCE_RECEIVED/owner has the subject `Café Lindenhof: Lukas Wolf accepted your offer for Fri 6 Nov, 18:00–23:00`.
  - The dispatcher e2e: the sent mail's subject uses names. A deleted actor appears as "Deleted user".
- [ ] **Step 2: Implement.** Render one notification email and one invite email to `.superpowers/sdd/<plan>/emails/*.html`. Screenshot them with Playwright using the installed Chrome, as Plan 4 Task 12 did (best effort; never weaken TLS), at 375 px and 800 px. Commit `feat(api): branded HTML emails with named notification copy`.

### Task 4: Import API follow-ups

Each item below needs a test that fails before the fix.

**Files:** the files named in each item, all under `apps/api/src/imports/` unless stated otherwise.

1. **`member-import.planner.ts` — LAST_ADMIN.** Check it once against the final admin set after all rows. Demoting A and promoting C in the same file passes in either order. Demoting the last two admins gives `LAST_ADMIN` on the row that empties the set.
2. **`member-import.applier.ts` — admin locks.** Lock the active admins only when a planned level differs from the stored one.
3. **`MembersModule` — providers.** It exports `MembersService`, and `ImportsModule` imports `MembersModule.register(env)` instead of providing its own copy. Prove a single instance, as Plan 5 Task 9 did for `DeactivationService`.
4. **`shift-import.planner.ts` — `updatedIds`.** Only rows without errors add to `updatedIds`.
5. **`shift-import.planner.ts` — `SHIFT_TOO_LONG`.** Check the 16 h limit after the ambiguous re-resolve, so a stored second-hour start that lasts 16 h re-imports cleanly.
6. **`sameSet` — one copy.** Move it to `apps/api/src/common/same-set.ts` (O(n) with a Set) and use it in `shifts.service` and the shift applier.
7. **`apply-retry.ts` — start timeout.** `isTxStartTimeout` also requires `code === 'P2028'`. Retries back off 50 ms × attempt. The final error for pool exhaustion is 503 `SERVICE_UNAVAILABLE` "The server is busy. Please try again." Add the code to `ERROR_CODES`/`STATUS_BY_CODE` if it is missing, plus a web message.
8. **Applier timeouts — injectable.** Replace the public mutable `timeoutMs` with an injection token `IMPORT_TX_TIMEOUT_MS` (default 60_000) that the tests override.
9. **Lifecycle audits — source.** `onShiftChanged` side-effect audits (`offer.shift_changed` and cancels) carry `metadata.source = 'CSV'` when they are called from the import. Pass `{ source }` through `updateInTx`.
10. **`shift-export.ts` — start of day.** Compute the range start with the deterministic local-time helper from `local-time.ts`, not with `startOf('day')`.
11. **`csv-reader.ts` — CRLF.** Keep `\r\n` inside quoted cells exactly as written. Normalise only the line endings between records.
12. **`csv-reader.ts` — `NO_HEADER`.** Return `listSeparator: ';'` (the default) and test it.
13. **`apps/web/src/features/imports/import-messages.ts` — unreachable OVERLAP.** Remove the unreachable OVERLAP text, and fix the "one place" comment to describe the server-message fallback.

- [ ] Write the failing tests, implement, run `npm run test:e2e -w apps/api -- imports exports demo-csv members`, the API unit tests and prettier. Commit per item group: `fix(api): …`.

### Task 5: Test hardening

Each test must fail against a deliberately broken implementation. Run it once, record it in the report, then restore the code.

1. **`apps/api/src/matching/preference.ts` and `apps/api/src/seed/demo-data.ts` `demoInstant` — DST days.** Both compute local wall times through the deterministic local-time helper. Unit tests run on the 2026-10-25 and 2027-03-28 Berlin transition days.
2. **`exports-shifts.e2e-spec.ts` — DST cleanup.** The DST round-trip cleanup runs in `finally`.
3. **`demo-csv.e2e-spec.ts` — exact instants.** Assert exact `startAt`/`endAt` ISO for S-1007 and the overnight S-2002 (June is UTC+2). After the apply, re-dry-run both files and expect `unchanged: 3`.
4. **`README.md` / `DEMO_ACCOUNTS.md`.** Name both `MEMBER_DEACTIVATED` (member file) and `ASSIGNEE_DEACTIVATED` (shift file).
5. **`apps/api/test/jest-e2e.config.cjs` — serial runs.** Set `maxWorkers: 1`.
6. **`imports-shifts.e2e-spec.ts` — blocked-PATCH poll and other cases.**
   - Filter the poll on this test's PATCH: `pid <> pg_backend_pid()` and query `ILIKE '%shifts%'`.
   - Add an e2e case for `'-late` unescape: unchanged.
   - In the cross-org case, assert `not.toContain(foreignShiftId)`.
   - In the update dry run, assert the shift's `version` and `updatedAt` are unchanged.
7. **`imports-members.e2e-spec.ts` — gaps.**
   - Two admins demoted in one file.
   - `37,5`.
   - `POSSIBLE_DUPLICATE` skips DEACTIVATED members.
   - Exact file-error values (no `arrayContaining`).
   - An EMPLOYEE gets 403 on an oversized body.
8. **`e2e/tests/people-flow.spec.ts` — week choice.** Pick the week from the seeded shift's actual date, read from the Schedule DOM or the API, not from "is it Sunday".

- [ ] Commit per group: `test: …`.

### Task 6: Web follow-ups

Copy and roles stay byte-identical, apart from the new text below.

1. **`ImportSection.tsx` — check results and in-flight imports.**
   - A non-422 apply failure (429, network) keeps the previous clean check, so Import stays enabled, and only the alert is shown.
   - Choosing a new file is disabled while an import request is in flight (`disabled` on the input), so a success can't be dropped.
   - Remove `role="alert"` from inside the `aria-live` region.
   - The double-click tests fire two `fireEvent.click`s inside one `act`.
   - Add tests for "same name, different content" and for a file read failure.
2. **`ExportSection.tsx` — URL cleanup.** `revokeObjectURL` runs in `finally`, after `setTimeout(…, 0)`.
3. **`PreferenceGrid.tsx` — "Try again".** The button shows "Trying again…" and is disabled while `isFetching`.
4. **Wordmark.** The mobile wordmark moves from `LoginPage` into the shared auth layout, so sign-up, the invite page and create-org show it too. Keep one `h1` per page.
5. **`MembersPage.tsx` — loading behaviour.**
   - Skill-name search waits for skills to load, so `…` never matches.
   - The members query uses `placeholderData: keepPreviousData`, so toggling "Show deactivated" keeps the search box and status mounted.
6. **Tests.**
   - `AccountPage.test.tsx`: replace the trivially-true post-navigation assertion with a real one (the notice on the login route).
   - `LoginPage` / `SignUpPage` / `AcceptInvitePage`: add one test each for `refreshSession` rejecting. Expect the generic error and the guard released.

- [ ] Run `npm test -w apps/web`, eslint and prettier. Commit `fix(web): …` per area.

### Task 7: E2E, docs and PR

**Files:**
- Modify: `e2e/tests/swap-flow.spec.ts`.
  - After Tom approves Lukas, Lukas's email subject must equal `Café Lindenhof: Tom Becker approved you for Anna Schmidt's shift {time}` (match the prefix up to "shift").
  - The mail's HTML contains the "Open ShiftSwap" CTA.
- Create: `e2e/tests/notifications.spec.ts` (`chromium` project).
  - Tom (manager) sees `Lukas Wolf accepted Anna Schmidt's offer for …`. That is one of his two seeded ACCEPTANCE_RECEIVED rows, so those rows need actor and owner IDs; see the seed note below.
  - Tom clicks "Mark as read" on it, and the badge drops by one.
  - Run axe.
- Seed: `apps/api/src/seed/seed-demo.ts` writes `actorMembershipId`/`ownerMembershipId` into the seeded notifications, so the demo shows named copy. Recipients and counts stay the same. Update the seed test.
- Docs: update `README.md` with one line on named notifications and the per-item button.
- SDD: the controller updates the live SDD §23 after merge. It notes "names resolved at read/send time; payload stores IDs only".

- [ ] Commit `test(e2e): named notifications, mark as read and email layout`. Push, then run `GH_TOKEN=$(gh auth token -u Bashlenix) gh pr create --base main --title "Clear notifications, better emails and follow-ups" --body-file <file>` (English, no attribution). Watch CI until `checks`, `stack-smoke` and `zero-setup` are green. Do not merge.
