import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD, logInToLindenhof, openPage, paceSignIn } from './helpers';

// Runs in the chromium-people project, which depends on the chromium project (see
// playwright.config.ts), so it starts only after swap-flow.spec.ts has finished against the
// same seeded demo data. The tests in this file depend on each other's order.
test.describe.configure({ mode: 'serial' });

const NEW_HIRE_EMAIL = `newhire+${Date.now()}@shiftswap.test`;
const NEW_HIRE_NAME = 'Nora Newhire';

async function expectNoSeriousAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? '')),
  ).toEqual([]);
}

/** Polls Mailpit (served through the web proxy) until the invite mail for `email` has arrived. */
async function inviteLinkFromMailpit(page: Page, email: string): Promise<string> {
  let link = '';
  await expect(async () => {
    const search = await page.request.get(
      `/mailpit/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`,
    );
    expect(search.ok()).toBe(true);
    const found = (await search.json()) as { messages?: { ID: string }[] };
    expect(found.messages?.length ?? 0).toBeGreaterThan(0);
    const message = await page.request.get(`/mailpit/api/v1/message/${found.messages![0].ID}`);
    expect(message.ok()).toBe(true);
    const body = (await message.json()) as { Text?: string; HTML?: string };
    const match = `${body.Text ?? ''}\n${body.HTML ?? ''}`.match(
      /https?:\/\/[^\s"'<>]+\/invites\/[\w-]+/,
    );
    expect(match).not.toBeNull();
    link = match![0];
  }).toPass({ timeout: 20_000, intervals: [500, 1000, 2000] });
  return link;
}

test('Maria invites a new person who creates an account and joins', async ({ page }) => {
  await logInToLindenhof(page, 'maria@shiftswap.test');
  await openPage(page, 'Members', 'Members');
  await page.getByRole('button', { name: 'Add person' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(NEW_HIRE_NAME);
  await dialog.getByLabel('Email (optional)').fill(NEW_HIRE_EMAIL);
  await dialog.getByRole('button', { name: 'Add person' }).click();
  await expect(page.getByText(`Invite sent to ${NEW_HIRE_EMAIL}.`)).toBeVisible();

  const link = await inviteLinkFromMailpit(page, NEW_HIRE_EMAIL);
  const path = new URL(link).pathname;

  // A fresh browser context has no session, like a real new hire.
  const guest = await page.context().browser()!.newContext({ baseURL: 'http://localhost:5173' });
  try {
    const guestPage = await guest.newPage();
    await guestPage.goto(path);
    await expect(
      guestPage.getByRole('heading', { level: 1, name: 'Join Café Lindenhof' }),
    ).toBeVisible();
    await expectNoSeriousAxeViolations(guestPage);
    await guestPage.getByRole('button', { name: 'Create account' }).click();
    await guestPage.getByLabel('Name').fill(NEW_HIRE_NAME);
    await guestPage.getByLabel('Password').fill(PASSWORD);
    await paceSignIn(guestPage);
    await guestPage.getByRole('button', { name: 'Create account and join' }).click();
    await expect(guestPage).toHaveURL(/\/orgs\/[^/]+(\/me\/shifts)?$/);
  } finally {
    await guest.close();
  }

  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: NEW_HIRE_NAME });
  // Exact badge text; the badge starts with an aria-hidden symbol, hence \W*.
  await expect(row.getByText(/^\W*Active$/)).toBeVisible();
});

test('Maria searches the members for "jonas"', async ({ page }) => {
  await logInToLindenhof(page, 'maria@shiftswap.test');
  await openPage(page, 'Members', 'Members');
  await page.getByRole('searchbox', { name: 'Search members' }).fill('jonas');
  await expect(
    page.getByRole('status').filter({ hasText: /^Showing 1 of \d+ members$/ }),
  ).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Jonas Braun' })).toHaveCount(1);
  await expect(page.getByRole('row').filter({ hasText: 'Anna Schmidt' })).toHaveCount(0);
});

test('Tom reads and clears his notifications', async ({ page }) => {
  await logInToLindenhof(page, 'tom@shiftswap.test');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: /^Notifications \(\d+\)$/ })).toBeVisible();
  await openPage(page, 'Notifications', 'Notifications');
  // The two seeded ACCEPTANCE_RECEIVED items.
  // Names come from the seeded actor/owner IDs; Mia is still active here, and a later
  // deactivation would not change her displayName anyway.
  const accepted = page
    .getByRole('listitem')
    .filter({ hasText: /(Lukas Wolf|Mia Hoffmann) accepted Anna Schmidt's offer for / });
  await expect(accepted).toHaveCount(2);
  await expect(accepted.filter({ hasText: 'Lukas Wolf accepted' })).toHaveCount(1);
  await expect(accepted.filter({ hasText: 'Mia Hoffmann accepted' })).toHaveCount(1);
  // notifications.spec (chromium project, runs earlier) already marked Lukas's row as read.
  // This depends on that order: chromium-people declares `dependencies: ['chromium']` in the
  // Playwright config, so it never runs first or alone.
  await expect(
    accepted.filter({ hasText: 'Lukas Wolf accepted' }).getByText('New', { exact: true }),
  ).toHaveCount(0);
  await expect(
    accepted.filter({ hasText: 'Mia Hoffmann accepted' }).getByText('New', { exact: true }),
  ).toHaveCount(1);
  await expectNoSeriousAxeViolations(page);

  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByText('All notifications marked as read.')).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();
  await expect(nav.getByRole('link', { name: /^Notifications \(/ })).toHaveCount(0);
});

test("Maria deactivates Mia and Mia's shifts become open shifts", async ({ page }) => {
  await logInToLindenhof(page, 'maria@shiftswap.test');
  await openPage(page, 'Members', 'Members');
  await page.getByRole('button', { name: 'Deactivate Mia Hoffmann' }).click();
  await page.getByRole('button', { name: 'Yes, deactivate' }).click();
  await expect(
    page.getByText(/^Deactivated\. \d+ future shifts? w(as|ere) posted as/),
  ).toBeVisible();

  await openPage(page, 'Schedule', 'Schedule');
  // The seed puts Mia's 13:00–19:00 shift tomorrow (Berlin time), so it can sit in next week.
  // Read the shift's real date from the API (it is open and unassigned after the deactivation)
  // and move forward only as many weeks as that date is ahead of today's week.
  const orgId = new URL(page.url()).pathname.match(/\/orgs\/([^/]+)/)![1];
  const now = new Date();
  const soon = new Date(now.getTime() + 3 * 24 * 3600_000);
  const listed = await page.request.get(
    `/api/v1/orgs/${orgId}/shifts?from=${encodeURIComponent(now.toISOString())}&to=${encodeURIComponent(soon.toISOString())}`,
  );
  expect(listed.ok()).toBe(true);
  const shifts = (await listed.json()) as {
    startAt: string;
    endAt: string;
    assignedMembershipId: string | null;
  }[];
  const berlin = (d: Date, opts: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', ...opts }).format(d);
  const miasShift = shifts.find(
    (sh) =>
      sh.assignedMembershipId === null &&
      berlin(new Date(sh.startAt), { hour: '2-digit', minute: '2-digit' }) === '13:00' &&
      berlin(new Date(sh.endAt), { hour: '2-digit', minute: '2-digit' }) === '19:00',
  );
  expect(miasShift, "Mia's reposted 13:00 shift is in the next 3 days").toBeDefined();
  const dayKey = (d: Date) => berlin(d, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayNumber = (d: Date) => {
    const [dd, mm, yyyy] = dayKey(d).split('/').map(Number);
    return Date.UTC(yyyy, mm - 1, dd) / 86_400_000;
  };
  // Days since Monday of today (Mon = 0 … Sun = 6); 1970-01-01 was a Thursday (index 3).
  const mondayIndex = (dayNumber(now) + 3) % 7;
  const daysAhead = dayNumber(new Date(miasShift!.startAt)) - dayNumber(now);
  const weeksAhead = Math.floor((mondayIndex + daysAhead) / 7);
  expect(weeksAhead).toBeGreaterThanOrEqual(0);
  expect(weeksAhead).toBeLessThanOrEqual(1);
  for (let i = 0; i < weeksAhead; i++) {
    await page.getByRole('link', { name: 'Next week' }).click();
    await expect(page.getByText(/^Week of /)).toBeVisible();
  }
  const unassigned = page
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: 'Unassigned' }) });
  await expect(unassigned.getByText('Open shift').first()).toBeVisible();
  // Mia's 13:00–19:00 shift (tomorrow) is in the Unassigned row too.
  await expect(unassigned.getByRole('button', { name: /13:00–19:00/ })).toBeVisible();
});

test('people screens have no serious or critical axe violations', async ({ page }) => {
  await logInToLindenhof(page, 'maria@shiftswap.test');
  for (const [nav, heading] of [
    ['Members', 'Members'],
    ['Settings', 'Settings'],
    ['Notifications', 'Notifications'],
    ['Audit', 'Audit log'],
  ]) {
    await openPage(page, nav, heading);
    await expect(page.getByText('Loading…')).toHaveCount(0);
    await expectNoSeriousAxeViolations(page);
  }
});
