# CSV Import / Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Managers import members and shifts from CSV, each as a dry-run preview followed by an all-or-nothing apply, and export shifts for a date range in the same format (SDD FR-21, FR-22, §22). Plan 4's remaining small items ship with it.

**Architecture:**
- One `imports` API module with three parts:
  - a CSV reader: delimiter detection, header check, limits, apostrophe un-escape;
  - a per-entity *planner*: it validates rows against the database and returns operations, row errors and warnings, without writing;
  - a per-entity *applier*: it re-plans inside one transaction under the global lock order, then writes.
- The dry run and the apply share the planner, so the preview and the apply cannot disagree.
- Export streams the import format back out. Rows with no `external_id` round-trip through a `shiftswap:<uuid>` reference.

**Tech Stack:**
- API: NestJS 11, Prisma 7 (raw SQL row locks), PostgreSQL 17, `csv-parse` / `csv-stringify` (new), luxon, `@nestjs/throttler`.
- Web: React + Vite, TanStack Query, Vitest + Testing Library.
- E2E: Playwright + axe.
- Shared: Zod 4.

**Spec:** `docs/sdd.md` (binding): §5 (CSV is Manager+), §19 (endpoints), §22 (CSV rules), §24 (`IMPORT_INVALID`), §26 (throttle, hostile uploads, CSV injection), §32 (CSV tests), §35 (failure scenarios).

## Global Constraints

### Endpoints (SDD §19)

All endpoints require MANAGER or higher and run through `OrgGuard`. Each one is added to the tenancy sweep.

| Method and path | Purpose |
|---|---|
| `POST /api/v1/orgs/:orgId/imports/members?dryRun=true\|false` | member import |
| `POST /api/v1/orgs/:orgId/imports/shifts?dryRun=true\|false` | shift import |
| `GET /api/v1/orgs/:orgId/exports/shifts?from=YYYY-MM-DD&to=YYYY-MM-DD` | shift export |

### Upload body

- The request body is the raw CSV text (`Content-Type: text/csv`), read with `express.text({ type: ['text/csv', 'text/plain'], limit: '1mb' })` on the imports routes only.
- Not stored anywhere (SDD §26).
- The web client sends the file contents directly.

### Columns

Header names are exact, case-insensitive and trimmed. Columns may be in any order. A missing or unknown column is a file error.

| CSV | Columns |
|---|---|
| Member | `external_id,display_name,email,skills,weekly_limit_hours,access_level` |
| Shift | `external_id,date,start,end,required_skills,assignee_external_id,location,notes` |

### File rules

- UTF-8, with a BOM stripped if present.
- Separator is `,`. It becomes `;` when the header line contains `;` and no `,` (German Excel).
- A header row is required.
- At most 1 MB and at most 5,000 data rows.
- Empty lines are skipped.
- Multi-value cells (`skills`, `required_skills`) use `;` when the separator is `,`, and `|` when the separator is `;`. Values are trimmed.

### Errors

- A row error is `{ row, column, code, message }`. `row` is the 1-based line number in the file, so the header is line 1. `column` is the header name, or `null` for whole-row or file errors.
- Warnings are `{ row, code, message }`.
- Dry run always returns 200 `ImportResultDto { dryRun: true, counts: { create, update, unchanged }, errors, warnings }`.
- Apply with any error writes nothing and returns 422 `IMPORT_INVALID` with `details: { rows: ImportRowError[] }`. This adds `IMPORT_INVALID` (422) to `ERROR_CODES` / `STATUS_BY_CODE`.
- Apply success returns 200 with `dryRun: false`, the same counts, `errors: []` and the warnings.

### Row error codes

`REQUIRED`, `INVALID_FORMAT`, `TOO_LONG`, `DUPLICATE_IN_FILE`, `UNKNOWN_SKILL`, `UNKNOWN_ASSIGNEE`, `ASSIGNEE_DEACTIVATED`, `MEMBER_DEACTIVATED`, `EMAIL_TAKEN`, `EMAIL_CHANGE_NOT_ALLOWED`, `ACCESS_LEVEL_FORBIDDEN`, `LAST_ADMIN`, `INVALID_TIME`, `SHIFT_TOO_LONG`, `OVERLAP`, `SHIFT_DELETED`.

File-level codes (`row: 0`): `MISSING_COLUMN`, `UNKNOWN_COLUMN`, `NO_HEADER`, `TOO_MANY_ROWS`, `FILE_TOO_LARGE`.

### Matching and upsert (SDD §22)

- `external_id` is the matching key.
  - A value that matches an existing record of this org updates it.
  - A row without `external_id` always creates.
  - Imports never delete.
- A value of the form `shiftswap:<uuid>` refers to the record's internal id, in `external_id` and in `assignee_external_id`. That is how exported rows without an external id round-trip.
- A created row stores `external_id` (unless it is a `shiftswap:` reference) and `source = 'CSV'`.
- An update whose values all equal the stored ones counts as `unchanged`. It writes nothing and audits nothing.

### Member rules

- `display_name` is required, 1–80 characters.
- `email` is optional. When present, it must be valid and must not belong to another member of the org, active or not, including a login's email; otherwise `EMAIL_TAKEN`.
- `skills` must name existing skills of the org. Matching is case-insensitive; otherwise `UNKNOWN_SKILL`.
- `weekly_limit_hours`:
  - empty means the org default;
  - otherwise 1–80 with at most one decimal, stored as minutes (rounded).
- `access_level`:
  - `EMPLOYEE` / `MANAGER` / `ADMIN`, case-insensitive; empty means `EMPLOYEE` on create and unchanged on update;
  - setting or changing `ADMIN` needs an ADMIN actor (`ACCESS_LEVEL_FORBIDDEN`);
  - demoting the last ACTIVE admin gives `LAST_ADMIN`.
- On create, a row with an email creates the member and an invite, mailed after commit (SDD §22 "invite created, sent on apply"). A row without an email creates a placeholder.
- On update:
  - `display_name`, `skills`, `weekly_limit_hours` and `access_level` are replaced;
  - `email` may be set only if the member has no email and no login (an invite is then issued). A different email than the stored one gives `EMAIL_CHANGE_NOT_ALLOWED`;
  - a DEACTIVATED member gives `MEMBER_DEACTIVATED`.
- Warning `POSSIBLE_DUPLICATE` is raised for a row without `external_id` whose `display_name` equals an existing ACTIVE member's name (case-insensitive).

### Shift rules

- `date` is `YYYY-MM-DD`, and `start` and `end` are `HH:mm`, all org-local in the org time zone.
- `end <= start` means the shift ends the next day.
- A local time that does not exist (the DST gap) gives `INVALID_TIME`.
- A shift longer than 16 h gives `SHIFT_TOO_LONG`.
- `required_skills` must name existing skills (`UNKNOWN_SKILL`).
- `assignee_external_id`:
  - empty means unassigned;
  - an unknown value gives `UNKNOWN_ASSIGNEE`;
  - a DEACTIVATED member gives `ASSIGNEE_DEACTIVATED`.
- `location` is at most 120 characters and `notes` at most 500 (`TOO_LONG`).
- Imported shifts are not eligibility-checked (SDD §22).
- Overlap is an error (resolving the open item in SDD §40 toward the current SDD text). `OVERLAP` applies when two file rows share an assignee and overlap (half-open intervals), or when a row overlaps an existing non-deleted shift of the same assignee, other than the shift the row updates.
- An update replaces start, end, skills, assignee, location and notes. It follows the shift-edit rules through `OfferLifecycle.onShiftChanged`:
  - changing the time or skills invalidates pending acceptances;
  - changing the assignee cancels the open offer (`SHIFT_REASSIGNED`).
- An update of a soft-deleted shift gives `SHIFT_DELETED`.
- Warning `POSSIBLE_DUPLICATE` is raised for a row without `external_id` whose start, end and assignee equal an existing non-deleted shift.

### Apply transaction

- Everything happens in one interactive transaction with a 60 s timeout. The planner re-runs inside it after the locks are taken.
- Lock order is global and never inverted:
  1. advisory email locks (`claimEmail`, sorted by lowercased email);
  2. open invites;
  3. OPEN offers of the shifts being updated (ascending id);
  4. those shifts (ascending id);
  5. memberships (assignees, or updated members plus all active admins when access levels change; ascending id, one ordered statement);
  6. skills (`FOR KEY SHARE`).
- If the set of OPEN offers changed between the read and the lock, retry, as `inShiftWriteTx` does (at most 3 attempts, then `VERSION_CONFLICT`).
- Audit: one row per written record, reusing the existing actions (`member.created`, `member.updated`, `invite.created`, `shift.created`, `shift.updated`), with `metadata.source = 'CSV'`. IDs and scheduling fields only.

### Export

- Shifts that start in the org-local range `[from 00:00, to + 1 day 00:00)` and are not deleted, ordered by start and then id.
- The range is at most 366 days; otherwise 400 `VALIDATION_FAILED`.
- Format: exactly the shift import columns. Multi-value cells are `;`-joined. The CSV is written with `csv-stringify`, using `,` and quoting as needed.
- Rows without an external id use `shiftswap:<id>`. An assignee without an external id uses `shiftswap:<membershipId>`.
- CSV injection: a cell starting with `=`, `+`, `-` or `@` gets a leading `'`. Import strips exactly one leading `'` when the next character is one of those four, so the round trip is exact.
- Response headers: `Content-Type: text/csv; charset=utf-8` and `Content-Disposition: attachment; filename="shifts-<from>-to-<to>.csv"`.

### Throttle and logs

- Both import endpoints are throttled to 10 requests per 60 s per client IP (SDD §26), using `ClientIpThrottlerGuard`, with 429 `RATE_LIMITED`.
- Logs hold IDs and counts only. Never log CSV content, names or emails.

### Dependencies

`csv-parse` and `csv-stringify` (exact current major) in `apps/api` only.

### Unchanged from Plans 2–4

- Error body `{error:{code,message,details}}`.
- WCAG 2.2 AA.
- No local Docker image builds; never weaken TLS.
- Git:
  - Bashlenix identity and the `github-personal` remote.
  - gh commands run with `GH_TOKEN=$(gh auth token -u Bashlenix)`; never `gh auth switch`.
  - English commits, with no Claude/Anthropic attribution.
- Run `npx prettier --check` on touched files before committing.
- Local API e2e tests use `DATABASE_URL=postgresql://shiftswap:shiftswap@localhost:5433/shiftswap`.

## Review Focus

1. **Preview passes, apply would not.** Another manager creates a conflicting member or shift between the preview and the apply. The apply re-validates under its locks and returns 422 with the new error, writing nothing. Owner: Task 3 and Task 5 tests.
2. **Overnight shift at a DST change.** In Europe/Berlin, a `22:00–06:00` shift on the night the clocks change is 9 h or 7 h long and is stored correctly. A `02:30` start on spring-forward day gives `INVALID_TIME`. Owner: Task 4 tests.
3. **Re-importing an export.** Exporting a week, then dry-running that file, reports every row `unchanged`, including notes that start with `-` and shifts without an external id. Owner: Task 6 test.
4. **German Excel file.** A `;`-separated file with a BOM, quoted cells containing `;`, and `|`-separated skills parses the same as the `,` version. Owner: Task 1 tests.
5. **Shift update with an open offer.** A row that changes the time of a shift with an OPEN give-away and pending acceptances invalidates those acceptances and notifies the candidates, exactly like a manual edit. Owner: Task 5 test.

---

### Task 1: CSV reader and shared import contract

**Files:**
- Create: `packages/shared/src/imports.ts` and its test.
- Modify: `packages/shared/src/index.ts`, `packages/shared/src/errors.ts` (`IMPORT_INVALID`), `apps/api/src/common/domain-error.ts` (422).
- Create: `apps/api/src/imports/csv-reader.ts` and `csv-reader.spec.ts`.
- Modify: `apps/api/package.json` (add `csv-parse` and `csv-stringify`).

**Interfaces:**
- Produces (shared):
  - `MEMBER_CSV_COLUMNS`, `SHIFT_CSV_COLUMNS` (readonly tuples, in the order listed above);
  - `IMPORT_MAX_BYTES = 1_048_576`, `IMPORT_MAX_ROWS = 5000`;
  - `ImportRowError`, `ImportWarning`, `ImportCounts`, `ImportResultDto`;
  - `IMPORT_ROW_CODES`.
- Produces (api):
  - `readCsv(text: string, columns: readonly string[]): { rows: CsvRow[]; listSeparator: ';' | '|'; errors: ImportRowError[] }`
  - `type CsvRow = { line: number; values: Record<string, string> }`
  - `unescapeCell(value: string): string`

- [ ] **Step 1: Failing tests.**
  - Comma file and semicolon file (with BOM) give equal rows. `listSeparator` is `;` and `|` respectively.
  - Columns may come in any order and in any case.
  - A missing column gives `{row:0, column:'email', code:'MISSING_COLUMN'}`. An extra column gives `UNKNOWN_COLUMN`.
  - An empty file gives `NO_HEADER`. 5,001 data rows give `TOO_MANY_ROWS`.
  - A quoted cell containing a separator and a newline survives.
  - Empty lines are skipped, and `line` counts file lines, header = 1.
  - `unescapeCell("'-late")` is `-late`; `unescapeCell("'hello")` is `'hello`; `unescapeCell("=1")` is `=1`.
- [ ] **Step 2: Implement** with `csv-parse/sync`, using its `bom: true` and `relax_column_count: false` options. Report a row with the wrong number of cells as `INVALID_FORMAT` (`column: null`).
- [ ] **Step 3: Run** `npm test -w packages/shared && npx jest src/imports -w apps/api`, expecting PASS. Commit `feat: CSV reader and import contract`.

### Task 2: Member import: planner and dry run

**Files:**
- Create: `apps/api/src/imports/member-import.planner.ts`, `apps/api/src/imports/imports.controller.ts`, `apps/api/src/imports/imports.module.ts`.
- Modify: `apps/api/src/app.module.ts` and `apps/api/src/app.factory.ts` (the text body parser, imports routes only). The JSON parser stays as it is for every other route.
- Test: `apps/api/test/imports-members.e2e-spec.ts`, plus the tenancy sweep.

**Interfaces:**
- `MemberImportPlanner.plan(db: Db, org: OrgContext, rows: CsvRow[], listSeparator): Promise<MemberPlan>`, where `MemberPlan = { ops: MemberOp[]; errors; warnings; counts }`.
- `MemberOp` is one of:
  - `{kind:'create', line, data}`
  - `{kind:'update', line, membershipId, data, setEmail?: string}`
  - `{kind:'unchanged', line, membershipId}`
- `data` holds the resolved `skillIds` and `weeklyLimitMin`.

- [ ] **Step 1: Failing e2e tests (dry run).** Each case below has its own test:
  - A valid file of 3 rows (1 new with email, 1 new placeholder, 1 update by `external_id`) gives counts `{create:2, update:1, unchanged:0}` and writes nothing. Membership and invite counts are unchanged.
  - Each member rule above gives its row error with the exact `{row, column, code}`.
  - The same `external_id` twice in the file gives `DUPLICATE_IN_FILE` on the second row.
  - The same email twice in the file also gives `DUPLICATE_IN_FILE`.
  - A `POSSIBLE_DUPLICATE` warning appears.
  - A MANAGER importing `ADMIN` gives `ACCESS_LEVEL_FORBIDDEN`.
  - Demoting the only admin gives `LAST_ADMIN`.
  - An EMPLOYEE caller gets 403.
  - A body over 1 MB gives 422 `IMPORT_INVALID` with `FILE_TOO_LARGE` (map the body-parser 413).
  - The 11th request in 60 s gives 429.
- [ ] **Step 2: Implement** the planner. It batches DB reads: skills, members by external id, emails and admins, each loaded once per file, never per row. Then implement the controller (`@MinAccess('MANAGER')`, `ClientIpThrottlerGuard` after the auth guards, `dryRun` parsed strictly as `true`/`false`, default `true`) and register it in the sweep with org-B params.
- [ ] **Step 3: Run** `npm run test:e2e -w apps/api -- imports-members tenancy-sweep`, expecting PASS. Commit `feat: member CSV import preview`.

### Task 3: Member import: apply

**Files:**
- Create: `apps/api/src/imports/member-import.applier.ts`.
- Modify: `apps/api/src/members/members.service.ts`. Extract `createInTx(tx, after, org, input, extra)` and `issueInvite`, so that `create`, `resendInvite` and the applier share one code path. The public behaviour of `create` and `resendInvite` does not change.
- Modify: the controller, for `dryRun=false`.
- Test: `apps/api/test/imports-members.e2e-spec.ts`.

**Interfaces:**
- `MemberImportApplier.apply(org: OrgContext, rows: CsvRow[], listSeparator, appOrigin?: string): Promise<ImportResultDto>`.
- `appOrigin` comes from the `x-app-origin` request header. `inviteLink` validates it, as it does for invites today.

- [ ] **Step 1: Failing e2e tests:**
  - Apply the valid file:
    - members are created with `source 'CSV'` and their `external_id`;
    - the email row gets an invite, and one invite mail is captured after commit;
    - the placeholder row gets no invite;
    - the update row's skills and limit are replaced;
    - audit rows carry `metadata.source = 'CSV'`.
  - Apply the same file again: counts are `{create:0, update:0, unchanged:3}`, and nothing new is written or audited.
  - A file with one bad row returns 422 `IMPORT_INVALID` with `details.rows`, and **nothing** is written. Check member, invite and audit counts, and that no mail was sent.
  - Review Focus 1: dry run is OK, then another member is created with row 2's email, then apply returns 422 `EMAIL_TAKEN` and nothing is written.
  - Setting an email on a placeholder that has none issues an invite. A different email on a member that already has one gives `EMAIL_CHANGE_NOT_ALLOWED`.
- [ ] **Step 2: Implement.**
  - The applier takes the locks in the global order: emails, then invites, then memberships, then skills.
  - It re-runs `plan` on the transaction client. If the plan has errors it throws `IMPORT_INVALID`; otherwise it writes, using `withAfterCommit` for the mails.
  - Run the existing members e2e tests to prove the extraction changed nothing.
- [ ] **Step 3: Run** `npm run test:e2e -w apps/api -- imports-members members invites`, expecting PASS. Commit `feat: apply member CSV imports`.

### Task 4: Shift import: planner and dry run

**Files:**
- Create: `apps/api/src/imports/shift-import.planner.ts`, `apps/api/src/imports/local-time.ts` and `local-time.spec.ts`.
- Modify: the controller.
- Test: `apps/api/test/imports-shifts.e2e-spec.ts`, plus the tenancy sweep.

**Interfaces:**
- `localRangeToInstants(date: string, start: string, end: string, tz: string): { startAt: Date; endAt: Date } | { error: 'INVALID_FORMAT' | 'INVALID_TIME' | 'SHIFT_TOO_LONG' }`
- `ShiftImportPlanner.plan(db, org, rows, listSeparator): Promise<ShiftPlan>` with `ShiftOp`:
  - `create`
  - `update` (with `shiftId` and a `before` snapshot)
  - `unchanged`

- [ ] **Step 1: Failing unit tests** for `local-time` (Europe/Berlin):
  - `2026-11-06 18:00–23:00` gives 17:00Z–22:00Z.
  - An overnight `22:00–06:00` gives an end on the next day.
  - On the fall-back night (2026-10-25), `22:00–06:00` is 9 h. On the spring-forward night (2027-03-28), it is 7 h.
  - `2027-03-28 02:30` gives `INVALID_TIME`.
  - `24:00` and `7:5` give `INVALID_FORMAT`.
  - `06:00–23:00` (17 h) gives `SHIFT_TOO_LONG`.
- [ ] **Step 2: Failing e2e tests (dry run):**
  - The counts for create, update and unchanged are right.
  - Each shift rule gives its error.
  - Overlap is detected between two file rows, and against an existing shift.
  - A row that updates shift X does not overlap with X's own old time.
  - A `shiftswap:<uuid>` reference updates the referenced shift.
  - A `shiftswap:` reference to another org's shift gives `UNKNOWN_*`. It never reaches the other org's data.
  - A soft-deleted shift gives `SHIFT_DELETED`.
  - `POSSIBLE_DUPLICATE` is raised.
- [ ] **Step 3: Implement.** Use luxon. Batch the overlap check: one query for every existing shift of the referenced assignees within [min start − 1 day, max end + 1 day]. Run the tests, expecting PASS. Commit `feat: shift CSV import preview`.

### Task 5: Shift import: apply

**Files:**
- Create: `apps/api/src/imports/shift-import.applier.ts`.
- Modify: `apps/api/src/shifts/shifts.service.ts`. Extract `createInTx` and `updateInTx`, which assume the caller holds the locks, so manual edits and imports share the write path and `onShiftChanged`. Public behaviour does not change.
- Test: `apps/api/test/imports-shifts.e2e-spec.ts`.

- [ ] **Step 1: Failing e2e tests:**
  - Apply creates and updates shifts. Each has `source 'CSV'` and its `external_id`, and is audited.
  - Re-applying the same file reports everything as unchanged.
  - One bad row returns 422 and writes nothing (shift, shift_skills and audit counts are unchanged).
  - **Review Focus 5:** an updated time on a shift with an OPEN give-away and a PENDING acceptance:
    - the acceptance becomes INVALIDATED;
    - the candidate gets an `ACCEPTANCE_INVALIDATED` notification;
    - the offer's `expiresAt` follows the new start.
  - An assignee change on a shift with an OPEN offer cancels it with `SHIFT_REASSIGNED`.
  - **Review Focus 1:** after a clean dry run, a manual overlapping shift is created; the apply then returns 422 `OVERLAP`.
  - **Concurrency:** apply runs alongside a manual PATCH of a shift in the file (`Promise.all`). Both end in a consistent state: no deadlock, and one of them gets `VERSION_CONFLICT` or both succeed in order.
  - **Performance:** 1,000 create rows apply in under 20 s locally.
- [ ] **Step 2: Implement** the lock order from Global Constraints, with retry on an OPEN-offer change. Run the shifts, offers and imports e2e tests, expecting PASS. Commit `feat: apply shift CSV imports`.

### Task 6: Shift export

**Files:**
- Create: `apps/api/src/imports/exports.controller.ts`, `apps/api/src/imports/shift-export.ts`.
- Test: `apps/api/test/exports-shifts.e2e-spec.ts`, plus the tenancy sweep.

- [ ] **Step 1: Failing e2e tests:**
  - **Headers and file:** the response headers are correct. The CSV has exactly the shift columns, and its rows are in the range, ordered, with deleted shifts excluded.
  - **Overnight:** an overnight shift exports `end < start`.
  - **Injection:**
    - notes `=SUM(A1)` export as `'=SUM(A1)`;
    - notes `-late` export as `'-late`;
    - a display name is never exported (the file has no name column).
  - **`shiftswap:` fallbacks:** a shift without an external id exports `shiftswap:<id>`, and so does an assignee without one.
  - **Range validation:** `from > to`, a range over 366 days and a bad date format each give 400.
  - **Access:** an EMPLOYEE gets 403.
  - **Review Focus 3:** export a seeded week, then dry-run import that file. Every row is `unchanged`, and there are no errors or warnings.
- [ ] **Step 2: Implement** with `csv-stringify/sync`. Run, expecting PASS. Commit `feat: export shifts as CSV`.

### Task 7: Demo data and sample files

**Files:**
- Modify: `apps/api/src/seed/demo-data.ts` and `seed-demo.ts`. Give the Café Lindenhof login members and placeholders external ids `E-001`…`E-006` in a fixed order, and the seeded Lindenhof shifts `S-1001`…`S-1008`, with `source 'MANUAL'`.
- Modify: the seed tests.
- Create: `docs/demo/members.csv`, which creates 2 new members (one with email `nina@shiftswap.test`, one placeholder) and updates `E-003`'s weekly limit.
- Create: `docs/demo/shifts.csv`, which creates 2 shifts next week for existing external ids (one overnight) and moves `S-1007` by one hour.
- Dates in the sample shifts file must stay valid as time passes, because the seed is relative to today. Use dates far enough ahead (fixed dates in 2027), and say so in the README.
- Create: `apps/api/test/demo-csv.e2e-spec.ts`, which dry-runs both sample files against the seed and expects no errors.
- Modify: `README.md`, `DEMO_ACCOUNTS.md`. Add an "Import / Export" walkthrough step, the `shiftswap:` note, and the overlap-is-an-error rule.

- [ ] Write the failing seed and demo-csv tests, then implement them, run them and commit `feat: demo external ids and sample CSV files`.

### Task 8: Import / Export page in the web app

**Files:**
- Create: `apps/web/src/features/imports/ImportExportPage.tsx`, `ImportSection.tsx`, `ExportSection.tsx`, and their tests.
- Modify: `apps/web/src/router.tsx` (`import`, Manager+ like the other team routes), `apps/web/src/features/org/OrgLayout.tsx` (a nav link "Import / Export" in the Team group), and `apps/web/src/lib/api.ts` (a text body upload helper that keeps the `x-app-origin` header).

**Copy:**
- Page heading: "Import / Export".
- One section per entity, titled "Import members" and "Import shifts", with:
  - a file input labelled "CSV file" (`accept=".csv,text/csv"`);
  - the links "Download member template" and "Download shift template". These generate a header-only CSV on the client from the shared columns.
  - the buttons "Check file" (dry run) and "Import" (apply).
- "Import" stays disabled until a dry run of the *same file contents* has returned zero errors. Choosing a new file resets it.
- Preview text: "{create} to create · {update} to update · {unchanged} unchanged".
- Errors appear in a table with the caption "Problems in this file" and the columns Line, Column, Problem. Problem is a plain-English message per code, defined in one map.
- Warnings appear in a list titled "Check these rows".
- Success: "Imported: {create} created, {update} updated." in a `role="status"` region.
- A 422 on apply shows the returned rows in the same table.
- The export section is titled "Export shifts". It has the inputs "From" and "To" (dates, defaulting to the current week, Monday to Sunday) and a "Download CSV" button, which fetches the file as a blob and downloads it with the server's filename.
- Accessibility: WCAG 2.2 AA. Errors appear as text with `aria-live`. Busy states use ref guards against double submission.

- [ ] **Step 1: Failing tests:**
  - "Import" is disabled before a check, disabled when the check finds errors, enabled after a clean check, and reset when a new file is chosen.
  - The error table renders the server rows.
  - Apply success shows the status text.
  - Double-clicking Import sends one request.
  - Export calls the right URL and triggers a download.
  - The templates contain exactly the shared columns.
  - The nav link appears only for Manager+.
- [ ] **Step 2: Implement** using the Plan 4 UI components (`PageHeader`, the table wrappers, `Badge`). Run `npm test -w apps/web`, eslint and prettier. Commit `feat(web): import and export page`.

### Task 9: Plan 4 leftovers

Each item is small. Group the commits by area. Each item needs a test that fails first, where one is possible.

1. **Preferences, simultaneous saves:** two simultaneous `PUT /me/preferences` from the same member must not 500. Lock the member's membership row `FOR NO KEY UPDATE` at the start of the transaction (memberships sit before skills in the lock order). Test it with `Promise.all`.
2. **Notification mailer:** the claim query also excludes `MEMBER_DEACTIVATED` (`AND type <> 'MEMBER_DEACTIVATED'`). This is defence in depth.
3. **Account module:** `AccountModule` stops providing a second `DeactivationService`. Export it from a small static `DeactivationModule`, imported by both `MembersModule` and `AccountModule`.
4. **Retention:** per-category counts are added only after a batch's transaction commits.
5. **Account page:** the error `<p>` no longer has `role="alert"` inside an `aria-live="polite"` wrapper. Keep the live wrapper and update the test query.
6. **Preference grid:** the empty top-left corner cell becomes `<th>` with sr-only "Day". A load error shows a "Try again" button that refetches.
7. **Login on mobile:** the screen shows the ShiftSwap wordmark above the card.
8. **E2E `swap-flow`:** delete the Mailpit messages (`DELETE /mailpit/api/v1/messages`) before the approval step, so a stale mail cannot satisfy the check.

- [ ] Commit per area: `fix(api): …`, `fix(web): …`, `test(e2e): …`.

### Task 10: E2E, docs and PR

**Files:**
- Create: `e2e/tests/csv-flow.spec.ts` (`chromium-people` project, after `people-flow`). As Tom:
  - Import / Export → Import members → upload `docs/demo/members.csv` → Check file → the preview counts match → Import → "Imported: …".
  - The Members search finds the new member. Mailpit has an invite for `nina@shiftswap.test`.
  - Import shifts → upload a shifts file with one overlapping row → the problems table shows `OVERLAP` → fix the file → import succeeds.
  - Export this week → the download has the shift header and at least one row.
  - Run axe on the page.
- [ ] Commit `test(e2e): cover CSV import and export`.
- [ ] Push. Open the PR with `GH_TOKEN=$(gh auth token -u Bashlenix) gh pr create --base main --title "CSV import and export" --body-file <file>`, with an English body and no attribution. Watch CI until `checks`, `stack-smoke` and `zero-setup` are green. Do not merge.
