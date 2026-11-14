import { expect, test } from '@playwright/test';
import { expectNoSeriousAxeViolations, logInToLindenhof, openPage } from './helpers';

// Runs after login.spec.ts (alphabetical order, one worker) against freshly seeded demo
// data. The tests change that data, so they depend on each other's order.
test.describe.configure({ mode: 'serial' });

const GIVE_AWAY_TIME = '18:00–23:00';
const BARISTA_TIME = '07:00–13:00';

test('main screens (before any change) have no serious or critical axe violations', async ({
  page,
}) => {
  await logInToLindenhof(page, 'tom@shiftswap.test');
  for (const [nav, heading] of [
    ['My shifts', 'My shifts'],
    ['Find extra shifts', 'Find extra shifts'],
    ['My requests', 'My requests'],
    ['Schedule', 'Schedule'],
    ['Offer review', 'Review'],
  ]) {
    await openPage(page, nav, heading);
    await expect(page.getByText('Loading…')).toHaveCount(0);
    await expectNoSeriousAxeViolations(page);
  }
});

test("Tom approves Lukas for Anna's give-away", async ({ page }) => {
  await logInToLindenhof(page, 'tom@shiftswap.test');
  await openPage(page, 'Offer review', 'Review');
  await page.getByRole('link', { name: new RegExp(`^Review .*${GIVE_AWAY_TIME}`) }).click();

  const detail = page.getByRole('region', { name: new RegExp(GIVE_AWAY_TIME) });
  await expect(detail.getByText('Lukas Wolf', { exact: true })).toBeVisible();
  await expect(detail.getByText('Mia Hoffmann', { exact: true })).toBeVisible();
  await expect(detail.getByText(/^Score \d+/)).toHaveCount(2);

  await expectNoSeriousAxeViolations(page);

  // Empty the inbox first, so a stale mail cannot satisfy the check below (via the web proxy).
  const cleared = await page.request.delete('/mailpit/api/v1/messages');
  expect(cleared.ok()).toBe(true);

  await detail.getByRole('button', { name: 'Approve Lukas Wolf' }).click();
  await expect(page.getByText('Approved Lukas Wolf.')).toBeVisible();
  await expect(detail.getByText(/^\W*Approved$/)).toBeVisible();
  await expect(detail.getByText(/^\W*Selected$/)).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Approve Lukas Wolf' })).toHaveCount(0);

  // The email goes out right after the approve request; a 60 s scheduler is the backstop.
  // Mailpit is served through the web proxy.
  let messageId = '';
  await expect(async () => {
    const search = await page.request.get(
      `/mailpit/api/v1/search?query=${encodeURIComponent('to:lukas@shiftswap.test')}`,
    );
    expect(search.ok()).toBe(true);
    const found = (await search.json()) as { messages?: { ID: string; Subject: string }[] };
    const mail = found.messages?.find((m) =>
      m.Subject.startsWith("Café Lindenhof: Tom Becker approved you for Anna Schmidt's shift"),
    );
    expect(mail).toBeDefined();
    messageId = mail!.ID;
  }).toPass({ timeout: 20_000, intervals: [500, 1000, 2000] });
  const message = await page.request.get(`/mailpit/api/v1/message/${messageId}`);
  expect(message.ok()).toBe(true);
  const body = (await message.json()) as { Text?: string; HTML?: string };
  expect(body.Text ?? '').toContain('/me/shifts');
  expect(body.HTML ?? '').toMatch(/<a href="[^"]*\/me\/shifts"[^>]*>Open ShiftSwap<\/a>/);
});

test('Lukas now has the shift Tom approved', async ({ page }) => {
  await logInToLindenhof(page, 'lukas@shiftswap.test');
  await openPage(page, 'My shifts', 'My shifts');
  await expect(
    page
      .getByRole('list', { name: 'Your shifts in the next 14 days' })
      .getByRole('heading', { name: new RegExp(GIVE_AWAY_TIME) }),
  ).toBeVisible();
  // His request is finished, and says the shift is his now.
  await openPage(page, 'My requests', 'My requests');
  const request = page
    .getByRole('region', { name: 'Finished' })
    .getByRole('listitem')
    .filter({ hasText: 'Taking a shift from Anna Schmidt' });
  await expect(request).toContainText(GIVE_AWAY_TIME);
  await expect(request.getByText(/^\W*Approved$/)).toBeVisible();
  await expect(request.getByText('This shift is on your schedule.')).toBeVisible();
});

test('Anna sees her approved give-away as no longer hers', async ({ page }) => {
  await logInToLindenhof(page, 'anna@shiftswap.test');
  await openPage(page, 'My requests', 'My requests');
  const request = page
    .getByRole('region', { name: 'Finished' })
    .getByRole('listitem')
    .filter({ hasText: 'Giving a shift away' })
    .filter({ hasText: GIVE_AWAY_TIME });
  await expect(request.getByText(/^\W*Approved$/)).toBeVisible();
  await expect(request.getByText('This shift is no longer yours.')).toBeVisible();
  await expect(request.getByRole('button')).toHaveCount(0);
});

test('Lukas is not offered the Barista open shift', async ({ page }) => {
  await logInToLindenhof(page, 'lukas@shiftswap.test');
  await openPage(page, 'Find extra shifts', 'Find extra shifts');
  // Wait for the list to render (list or empty state) before asserting absence.
  await expect(
    page
      .getByRole('list', { name: 'Extra shifts you can take' })
      .or(page.getByText('No extra shifts right now.')),
  ).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: new RegExp(BARISTA_TIME) })).toHaveCount(0);
});

test('Anna claims the open Barista shift', async ({ page }) => {
  await logInToLindenhof(page, 'anna@shiftswap.test');
  await openPage(page, 'Find extra shifts', 'Find extra shifts');
  const card = page
    .getByRole('list', { name: 'Extra shifts you can take' })
    .getByRole('listitem')
    .filter({ hasText: BARISTA_TIME });
  await expect(card).toBeVisible();
  await expect(card).toContainText('Open shift. It is yours as soon as you take it.');
  await expectNoSeriousAxeViolations(page);
  await card.getByRole('button', { name: /^Take this shift/ }).click();
  await expect(page.getByText('Shift taken. It is now on your schedule.')).toBeVisible();

  await openPage(page, 'My shifts', 'My shifts');
  // Anna already had the 07:00–13:00 Barista shift the day before; now there are two.
  await expect(
    page
      .getByRole('list', { name: 'Your shifts in the next 14 days' })
      .getByRole('heading', { name: new RegExp(BARISTA_TIME) }),
  ).toHaveCount(2);
});
