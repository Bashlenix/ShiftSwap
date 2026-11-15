# Demo accounts

Password for every account: `ShiftSwap-Demo-2026`

| Email                | Name         | Memberships                                          |
| -------------------- | ------------ | ---------------------------------------------------- |
| maria@shiftswap.test | Maria Keller | Café Lindenhof — ADMIN                               |
| tom@shiftswap.test   | Tom Becker   | Café Lindenhof — MANAGER                             |
| anna@shiftswap.test  | Anna Schmidt | Café Lindenhof — EMPLOYEE                            |
| lukas@shiftswap.test | Lukas Wolf   | Café Lindenhof — EMPLOYEE; Hotel Seeblick — EMPLOYEE |
| mia@shiftswap.test   | Mia Hoffmann | Café Lindenhof — EMPLOYEE                            |
| sara@shiftswap.test  | Sara Yilmaz  | Hotel Seeblick — ADMIN                               |

Placeholder (no login, no email): Paul Weber, Café Lindenhof — EMPLOYEE.

Pending invite (no login yet): Jonas Braun, `jonas@shiftswap.test`, Café Lindenhof — EMPLOYEE.

Demo inbox: open /mailpit/ on the app address.

## Two-minute demo

Seeded shifts are relative to today (Europe/Berlin) and reset on every API start. The seeded exchange (Lukas ↔ Mia) expires tomorrow at 11:00; restarting the API (re-seeding) restores it. Skills: Café Lindenhof has Barista, Service, Kitchen; Hotel Seeblick has Front desk.

1. Log in as Tom (manager) → Offer review → open Anna's give-away offer → see each candidate's score breakdown (Lukas and Mia) → approve Lukas.
2. Log in as Lukas → Find extra shifts does not list the Barista open shift (he fails the daily hour limit and minimum rest).
3. Log in as Anna → Find extra shifts → Take this shift on the Barista shift.
4. Log in as Maria (admin) → Members → Add person with a fresh email → open the demo inbox (`/mailpit/`) → open the invite link → Create account → you land in Café Lindenhof as the new member. Seeded extra: Jonas Braun (`jonas@shiftswap.test`) already has a pending invite (the seed sends no email; use Resend invite on Members to get the mail).
5. Log in as Tom → the nav shows Notifications (2 unread acceptances on Anna's give-away) → Mark all as read.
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
