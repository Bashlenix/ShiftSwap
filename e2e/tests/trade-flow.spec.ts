import { expect, test, type Page } from '@playwright/test';
import {
  expectNoHorizontalScroll,
  expectNoSeriousAxeViolations,
  expectTouchTarget,
  logInToLindenhof,
  openPage,
} from './helpers';

// Runs in the chromium project after swap-flow.spec.ts (alphabetical order, one worker), so
// Lukas already holds Anna's former 18:00–23:00 give-away shift. Mia's 13:00–19:00 shift and
// Lukas's 17:00–23:00 shift are in the seeded PROPOSED exchange, and people-flow later needs
// Mia's 13:00–19:00 shift, so this journey swaps Mia's overnight shift instead. That leaves
// exactly one compatible option for it: Lukas's 18:00–23:00 shift. The tests in this file
// depend on each other's order.
test.describe.configure({ mode: 'serial' });

const MIA_GIVES = '22:00–06:00'; // overnight, shown as "22:00–06:00 (+1)"
const LUKAS_GIVES = '18:00–23:00';
const MOBILE = { width: 375, height: 800 };

function myShiftsTable(page: Page) {
  return page.getByRole('table', { name: 'Your shifts in the next 14 days' });
}

test('Mia proposes to exchange her overnight shift with Lukas (375 px wide)', async ({ page }) => {
  await page.setViewportSize(MOBILE);
  await logInToLindenhof(page, 'mia@shiftswap.test');
  await openPage(page, 'My shifts', 'My shifts');

  const row = myShiftsTable(page)
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: new RegExp(MIA_GIVES) }) });
  await row.getByRole('button', { name: 'Exchange' }).click();

  const dialog = page.getByRole('dialog', { name: 'Exchange this shift' });
  const propose = dialog.getByRole('button', {
    name: new RegExp(`^Propose exchange with Lukas Wolf, .*${LUKAS_GIVES}`),
  });
  await expect(propose).toBeVisible();
  // Lukas's 17:00–23:00 shift is already in the seeded exchange, so it is not offered again.
  await expect(dialog.getByRole('button', { name: /^Propose exchange/ })).toHaveCount(1);
  await expectNoHorizontalScroll(page);
  await expectTouchTarget(propose);
  await expectTouchTarget(dialog.getByRole('button', { name: 'Close' }));
  await expectNoSeriousAxeViolations(page);

  await propose.click();
  await expect(page.getByText(/^Exchange proposed to Lukas Wolf\./)).toBeVisible();
  // Proposing changes nothing yet: the shift is held, not moved.
  await expect(row.getByRole('link', { name: 'In an exchange' })).toBeVisible();
});

test('Lukas is notified and accepts in My trades (375 px wide)', async ({ page }) => {
  await page.setViewportSize(MOBILE);
  await logInToLindenhof(page, 'lukas@shiftswap.test');

  // The in-app notification deep-links to this exact exchange.
  await openPage(page, 'Notifications', 'Notifications');
  const item = page
    .getByRole('listitem')
    .filter({ hasText: 'Mia Hoffmann asks to exchange your shift ' });
  await expect(item).toHaveCount(1);
  await expect(item).toContainText(LUKAS_GIVES);
  await expect(item.getByRole('link', { name: 'My trades' })).toHaveAttribute(
    'href',
    /\/orgs\/[^/]+\/me\/trades\/[0-9a-f-]{36}$/,
  );
  await item.getByRole('link', { name: 'My trades' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Exchange with Mia Hoffmann' }),
  ).toBeVisible();

  await openPage(page, 'My trades', 'My trades');
  const waiting = page.getByRole('region', { name: 'Waiting for you' });
  const acceptName = { name: 'Accept exchange with Mia Hoffmann' };
  const accept = waiting.getByRole('button', acceptName);
  await expect(accept).toBeVisible();
  // His own seeded request to Mia sits under Sent, not here.
  await expect(
    waiting.getByRole('listitem').filter({ has: page.getByRole('button', acceptName) }),
  ).toContainText(MIA_GIVES);
  await expectNoHorizontalScroll(page);
  await expectTouchTarget(accept);
  await expectTouchTarget(
    waiting.getByRole('button', { name: 'Decline exchange with Mia Hoffmann' }),
  );
  await expectNoSeriousAxeViolations(page);

  await accept.click();
  await expect(page.getByText(/^Accepted\. A manager still has to approve/)).toBeVisible();
  const withManager = page.getByRole('region', { name: 'Waiting for a manager' });
  await expect(withManager.getByRole('link', { name: 'Exchange with Mia Hoffmann' })).toBeVisible();
});

test('Tom approves the exchange in Review', async ({ page }) => {
  await logInToLindenhof(page, 'tom@shiftswap.test');
  await openPage(page, 'Offer review', 'Review');
  const ready = page.getByRole('region', { name: 'Ready to approve' });
  const approve = ready.getByRole('button', {
    name: 'Approve exchange between Mia Hoffmann and Lukas Wolf',
  });
  await expect(approve).toBeVisible();
  await expectNoSeriousAxeViolations(page);
  await approve.click();
  await expect(
    page.getByText('Approved. Mia Hoffmann and Lukas Wolf have swapped shifts.'),
  ).toBeVisible();
  await expect(approve).toHaveCount(0);
});

test("Mia now works Lukas's former shift", async ({ page }) => {
  await logInToLindenhof(page, 'mia@shiftswap.test');
  await openPage(page, 'My shifts', 'My shifts');
  const shifts = myShiftsTable(page);
  await expect(shifts.getByRole('rowheader', { name: new RegExp(LUKAS_GIVES) })).toHaveCount(1);
  await expect(shifts.getByRole('rowheader', { name: new RegExp(MIA_GIVES) })).toHaveCount(0);
});

test("Lukas now works Mia's former overnight shift", async ({ page }) => {
  await logInToLindenhof(page, 'lukas@shiftswap.test');
  await openPage(page, 'My shifts', 'My shifts');
  const shifts = myShiftsTable(page);
  await expect(shifts.getByRole('rowheader', { name: new RegExp(MIA_GIVES) })).toHaveCount(1);
  await expect(shifts.getByRole('rowheader', { name: new RegExp(LUKAS_GIVES) })).toHaveCount(0);
});
