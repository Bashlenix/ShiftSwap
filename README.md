# ShiftSwap

ShiftSwap is a multi-tenant B2B web app that replaces WhatsApp-style shift swapping with a validated, auditable workflow for small shift-based businesses (restaurants, cafés, hotels, retail).

## Try it

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/Bashlenix/ShiftSwap?quickstart=1)

Click the badge. A browser tab with the login page opens once the app has started; nothing is built, the ready-made images of `main` are downloaded. Nothing to type in the terminal.

Password for every account: `ShiftSwap-Demo-2026`

| Email                | Name         | Memberships                                          |
| -------------------- | ------------ | ---------------------------------------------------- |
| maria@shiftswap.test | Maria Keller | Café Lindenhof — ADMIN                               |
| tom@shiftswap.test   | Tom Becker   | Café Lindenhof — MANAGER                             |
| anna@shiftswap.test  | Anna Schmidt | Café Lindenhof — EMPLOYEE                            |
| lukas@shiftswap.test | Lukas Wolf   | Café Lindenhof — EMPLOYEE; Hotel Seeblick — EMPLOYEE |
| mia@shiftswap.test   | Mia Hoffmann | Café Lindenhof — EMPLOYEE                            |
| sara@shiftswap.test  | Sara Yilmaz  | Hotel Seeblick — ADMIN                               |

### Screens

- **My shifts**: your next 14 days. Each shift has one action, Change this shift, which leads to Exchange this shift (swap with a colleague's shift) or Give this shift away.
- **Find extra shifts**: take an open shift or ask for a shift a colleague gives away; only shifts you are allowed to take are listed.
- **My requests**: every exchange, give-away and request to take a shift, with its status, who acts next and whether the shift is still yours; answer, withdraw or cancel here.
- **Availability**: times you can't work (hard block).
- **Schedule** (managers): the week's roster.
- **Offer review** (managers): candidates with score breakdown; approve one. Exchanges both colleagues agreed to wait here for approval too.

### Two-minute demo

Seeded shifts are relative to today (Europe/Berlin) and reset on every API start. The seeded exchange (Lukas ↔ Mia) expires tomorrow at 11:00; restarting the API (re-seeding) restores it. Skills: Café Lindenhof has Barista, Service, Kitchen; Hotel Seeblick has Front desk.

1. Log in as Tom (manager) → Offer review → open Anna's give-away offer → see each candidate's score breakdown (Lukas and Mia) → approve Lukas.
2. Log in as Lukas → Find extra shifts does not list the Barista open shift (he fails the daily hour limit and minimum rest).
3. Log in as Anna → Find extra shifts → Take this shift on the Barista shift.
4. Log in as Maria (admin) → Members → Add person with a fresh email → open the demo inbox (`/mailpit/`) → open the invite link → Create account → you land in Café Lindenhof as the new member. Seeded extra: Jonas Braun (`jonas@shiftswap.test`) already has a pending invite (the seed sends no email; use Resend invite on Members to get the mail).
5. Log in as Tom → the nav shows Notifications (2 unread acceptances on Anna's give-away) → each row names who accepted whose offer, with a per-item Mark as read button next to Mark all as read. Names are looked up when a notification is shown or emailed; only IDs are stored.
6. Log in as Maria → Members → Deactivate Mia → her future shifts show as open shifts in Schedule.
7. Log in as Anna → Availability → Weekly preferences: set a time to Preferred or Avoid. Preferences only affect ranking; they never block a shift. Lukas and Mia have seeded preferences that change the ranking Tom sees in step 1 (Lukas +40, Mia +0).
8. Swap events send email: after Tom approves Lukas in step 1, Lukas gets an email in the demo inbox (`/mailpit/`).
9. Log in as a non-admin demo account (for example Anna or Mia) → Account → Delete account. Deleting a demo account lasts only until the Codespace restarts, because the demo data is re-seeded on every API start. Maria and Sara are the only admins of their organisations, so deleting them is blocked with "You are the last admin of {organisation name}. Make another member an admin first."
10. Log in as Tom (manager) → Import / Export (nav) → pick `docs/demo/members.csv` → Check file → Import. This invites Nina (`nina@shiftswap.test`, EMPLOYEE), adds Felix Neumann as a placeholder and sets Anna's weekly limit to 25 hours. Then do the same with `docs/demo/shifts.csv`: it adds two shifts (one overnight) and moves S-1007 to a new date. The sample shifts use fixed June 2030 dates: the seeded shifts are relative to today (always within the next week), so dates far ahead never overlap them and the files stay valid as time passes. Check file shows what would change without writing anything; Import applies it. Rules to know:
    - A row is matched by its `external_id` (the seed gives Café Lindenhof members `E-001`…`E-006` and shifts `S-1001`…`S-1010`). A row without one always creates.
    - A `shiftswap:<id>` value means the app's own internal id. Exports use it for rows without an `external_id`, so an exported file can be imported again. An unknown `shiftswap:` id, or one from another organisation, in `external_id` gives INVALID_FORMAT.
    - Overlapping shifts for the same person are an error (OVERLAP), within the file or against existing shifts. Imports never delete anything.
    - Export shifts as CSV (a date range of at most 366 days) from the same page.
    - The sample files never touch Mia (`E-005`), so they still work after you deactivate her in step 6. A deactivated member in the members file gives MEMBER_DEACTIVATED; a deactivated assignee in the shifts file gives ASSIGNEE_DEACTIVATED.
11. Shift exchange: log in as Mia → My requests → Needs your answer: Lukas asks to exchange his 17:00–23:00 shift for your 13:00–19:00 shift → Accept. Then log in as Tom → Offer review → Ready to approve → Approve; both My shifts pages now show the swapped shifts. Nothing changes until the manager approves, and nothing is approved automatically. To start one yourself: My shifts → Change this shift → Exchange this shift → choose a suggested colleague shift → review → Propose exchange. Suggestions are ranked and explained; nothing is sent or swapped until you press Propose exchange, the colleague accepts and a manager approves. A "Mutually interested match" means the colleague marked their shift as open to exchange; a "Potential match" means they have not said either way. You can mark your own shift with "Let colleagues see I'm open to exchanging this shift" in the same dialog. Seeded example: Mia's overnight 22:00–06:00 shift shows Anna's 09:00–17:00 shift on the same day as a mutually interested match first (Anna opted in), then Lukas's 12:00–17:00 shift the day before as a potential match; after step 1 Lukas's 18:00–23:00 shift is a potential match too. Mia's overnight shift is opted in as well. Give this shift away is the other choice in the same dialog. My requests shows every request with its status and whether the shift is still yours. Do step 11 after step 2 (approving the seeded exchange changes Lukas's hours, which step 2 checks) and before step 6 (deactivating Mia closes her open exchange).

Demo inbox: open `/mailpit/` on the app address (the same address as the app, for example `<app address>/mailpit/`).

If no tab opened: Ports tab → ShiftSwap (port 5173) → globe icon.

If something goes wrong in the Codespace, the terminal can show the server logs: `docker compose logs api` (or `web`, `db`). From your own machine: `gh codespace logs` or `gh codespace ssh`.

Security events are logged at `warn` with a `securityEvent` field: failed sign-ins, rate-limit hits (HTTP 429), blocked origins, requests for an organisation you are not an active member of, and requests above your access level. They hold IDs, method and path only (no email, name, IP address or origin). Filter them with `docker compose logs api | grep securityEvent`.

The Codespace runs the published version of `main`, also when you open it on another branch. To run the code of your branch, run `scripts/codespace-build.sh` in the terminal (takes a few minutes and resets the demo data). For lint, unit tests and the Git hooks in a Codespace, run `npm ci` once; it is not run automatically, because it would slow down the start. If the Codespace cannot start because the images could not be downloaded, try "Codespaces: Rebuild Container" later.

Restarting or resuming the Codespace resets the demo data and logs you out. That is on purpose: every start gives a clean demo.

## Run locally with Docker

You only need Docker (for example Docker Desktop, started) and a clone of this repository. In its folder, run:

```bash
docker compose up
```

The first start builds the app and takes several minutes. When it is up, open http://127.0.0.1:5173 and log in with a demo account from the table above.

If a local Postgres already uses port 5432, publish the database on another port:

```bash
DB_PORT=5433 docker compose up
```

In Windows PowerShell: `$env:DB_PORT=5433; docker compose up`.

The API checks its environment variables at start-up (`apps/api/src/config/env.ts`). An invalid value (for example `SEED_ON_START=yes` or `PORT=abc`) stops the container before migrations (Compose keeps restarting it with the same error until fixed), and `docker compose logs api` names every bad variable and the rule it breaks (never the value).

### Run the tests

This also needs Node.js 22.

```bash
docker compose up -d --wait db
npm ci
npm test
npm run test:e2e -w @shiftswap/api
```

With `DB_PORT=5433`, also set `DATABASE_URL=postgresql://shiftswap:shiftswap@localhost:5433/shiftswap` for the last command (it creates and uses a separate `shiftswap_test` database).

The matching rules (eligibility, ranking, preferences, time helpers) also have property-based tests (`apps/api/src/matching/matching.properties.spec.ts`, using `fast-check`): each rule is checked against hundreds of generated shifts, timezones and limits (including weeks around DST switches), with the expected result worked out independently of the code under test. A failure prints the smallest input that breaks it and the seed to replay it. They run with `npm test`.

`npm run test:coverage` runs all of the above with coverage, as CI does. Like `test:e2e`, it needs the database (and the same `DATABASE_URL` with `DB_PORT=5433`). Each workspace fails below 90% lines, statements and functions or 85% branches; the floors live in `apps/api/test/jest-coverage.config.cjs`, `apps/web/vite.config.ts` and `packages/shared/vitest.config.ts`. Reports land in `coverage/` of each workspace.

### Git hooks

`npm ci` (or `npm install`) installs them (Husky). Before a commit, staged files are linted and formatted (`lint-staged`). Before a push, `npm run typecheck` and `npm test` run. Skip once with `--no-verify`.

## Docs

See [docs/sdd.md](docs/sdd.md) for the full software design document.
