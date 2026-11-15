import { expect, test, type Page } from '@playwright/test';
import {
  expectNoHorizontalScroll,
  expectNoSeriousAxeViolations,
  expectTouchTarget,
  logInToLindenhof,
  openPage,
} from './helpers';

// Runs in the chromium project after swap-flow.spec.ts (alphabetical order, one worker), but
// only uses shifts that exist on a fresh seed, so it also runs alone. Mia's 13:00–19:00 shift
// and Lukas's 17:00–23:00 shift are in the seeded PROPOSED exchange, and people-flow later needs
// Mia's 13:00–19:00 shift, so this journey swaps Mia's overnight shift instead. Its suggestions:
// Anna's 09:00–17:00 shift, which Anna opted in (a mutual match, ranked first), and Lukas's
// 12:00–17:00 shift (a potential match), plus Lukas's 18:00–23:00 shift once swap-flow gave it
// to him. The proposal uses Lukas's 12:00–17:00 shift. The tests in this file depend on each
// other's order.
test.describe.configure({ mode: 'serial' });

const MIA_GIVES = '22:00–06:00'; // overnight, shown as "22:00–06:00 (+1)"
const LUKAS_GIVES = '12:00–17:00'; // seeded, never opted in
const ANNA_OFFERS = '09:00–17:00';
const MOBILE = { width: 375, height: 800 };

function myShifts(page: Page) {
  return page.getByRole('list', { name: 'Your shifts in the next 14 days' });
}

test('Mia proposes to exchange her overnight shift with Lukas (375 px wide)', async ({ page }) => {
  await page.setViewportSize(MOBILE);
  await logInToLindenhof(page, 'mia@shiftswap.test');
  await openPage(page, 'My shifts', 'My shifts');

  const card = myShifts(page)
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: new RegExp(MIA_GIVES) }) });
  // One entry point, then the choice between an exchange and a give-away.
  await card.getByRole('button', { name: /^Change this shift/ }).click();
  const choice = page.getByRole('dialog', { name: 'Change this shift' });
  await expect(choice.getByRole('button', { name: 'Give away', exact: true })).toBeVisible();
  await expectTouchTarget(choice.getByRole('button', { name: 'Exchange', exact: true }));
  await expectNoSeriousAxeViolations(page);
  await choice.getByRole('button', { name: 'Exchange', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Exchange this shift' });
  const choose = dialog.getByRole('button', {
    name: new RegExp(`^Choose exchange with Lukas Wolf, .*${LUKAS_GIVES}`),
  });
  await expect(choose).toBeVisible();
  // Lukas's 17:00–23:00 shift is already in the seeded exchange, so it is not offered again.
  const options = dialog.getByRole('button', { name: /^Choose exchange/ });
  expect(await options.count()).toBeGreaterThanOrEqual(2);
  // Each suggestion says what kind of match it is and why, in plain words.
  await expect(options.first()).toHaveAccessibleName(
    new RegExp(`^Choose exchange with Anna Schmidt, .*${ANNA_OFFERS}`),
  );
  // `has` locators are resolved inside each list item, so they start from `page`.
  const suggestion = (name: string, time: string) =>
    dialog.getByRole('listitem').filter({
      has: page.getByRole('button', {
        name: new RegExp(`^Choose exchange with ${name}, .*${time}`),
      }),
    });
  const annaCard = suggestion('Anna Schmidt', ANNA_OFFERS);
  await expect(annaCard.getByText('Mutually interested match')).toBeVisible();
  await expect(annaCard.getByText('Coworker has expressed interest in exchanging')).toBeVisible();
  const lukasCard = suggestion('Lukas Wolf', LUKAS_GIVES);
  await expect(lukasCard.getByText('Potential match')).toBeVisible();
  await expect(lukasCard.getByText('Both schedules are compatible')).toBeVisible();
  await expect(dialog).not.toContainText(/MUTUAL_INTEREST|POTENTIAL|score/);
  await expectNoHorizontalScroll(page);
  await expectTouchTarget(choose);
  await expectTouchTarget(lukasCard);
  await expectTouchTarget(dialog.getByRole('button', { name: 'Back' }));
  await expectNoSeriousAxeViolations(page);

  // Review exactly which shifts change before anything is sent.
  await choose.click();
  await expect(dialog.getByText('You give')).toBeVisible();
  await expect(dialog.getByText('You get from Lukas Wolf')).toBeVisible();
  await expect(dialog).toContainText(MIA_GIVES);
  await expect(dialog).toContainText(LUKAS_GIVES);
  await expect(dialog.getByText('Potential match')).toBeVisible();
  const send = dialog.getByRole('button', { name: 'Propose exchange' });
  await expectTouchTarget(send);
  await expectNoHorizontalScroll(page);
  await expectNoSeriousAxeViolations(page);

  await send.click();
  await expect(page.getByText(/^Exchange request sent to Lukas Wolf\./)).toBeVisible();
  // Sending changes nothing yet: the shift is held, not moved.
  await expect(card.getByText('In an exchange request')).toBeVisible();
  await expect(card.getByRole('link', { name: 'View exchange request' })).toBeVisible();
  await expect(card.getByRole('button', { name: /^Change this shift/ })).toHaveCount(0);

  // My requests shows who acts next and that the shift is still hers.
  await openPage(page, 'Requests', 'My requests');
  const request = page
    .getByRole('region', { name: 'In progress' })
    .getByRole('listitem')
    .filter({ hasText: 'Exchange with Lukas Wolf' })
    .filter({ hasText: MIA_GIVES });
  await expect(request.getByText(/^\W*Awaiting coworker$/)).toBeVisible();
  await expect(request.getByText('You are still assigned to your own shift.')).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test('Lukas is notified and accepts in My requests (375 px wide)', async ({ page }) => {
  await page.setViewportSize(MOBILE);
  await logInToLindenhof(page, 'lukas@shiftswap.test');

  // The in-app notification deep-links to this exact exchange.
  await openPage(page, 'Notifications', 'Notifications');
  const item = page
    .getByRole('listitem')
    .filter({ hasText: 'Mia Hoffmann asks to exchange your shift ' });
  await expect(item).toHaveCount(1);
  await expect(item).toContainText(LUKAS_GIVES);
  await expect(item.getByRole('link', { name: 'View exchange request' })).toHaveAttribute(
    'href',
    /\/orgs\/[^/]+\/me\/trades\/[0-9a-f-]{36}$/,
  );
  await item.getByRole('link', { name: 'View exchange request' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Exchange with Mia Hoffmann' }),
  ).toBeVisible();

  await openPage(page, 'Requests', 'My requests');
  const waiting = page.getByRole('region', { name: 'Needs your answer' });
  const acceptName = { name: 'Accept exchange with Mia Hoffmann' };
  const accept = waiting.getByRole('button', acceptName);
  await expect(accept).toBeVisible();
  // His own seeded request to Mia sits under In progress, not here.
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
  // Accepted is not completed: it waits for a manager and no shift has moved.
  const accepted = page
    .getByRole('region', { name: 'In progress' })
    .getByRole('listitem')
    .filter({ hasText: MIA_GIVES });
  await expect(accepted.getByText(/^\W*Awaiting manager$/)).toBeVisible();
  await expect(accepted.getByText('You are still assigned to your own shift.')).toBeVisible();
  await openPage(page, 'My shifts', 'My shifts');
  await expect(myShifts(page).getByRole('heading', { name: new RegExp(MIA_GIVES) })).toHaveCount(0);
  await expect(myShifts(page).getByRole('heading', { name: new RegExp(LUKAS_GIVES) })).toHaveCount(
    1,
  );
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
  const shifts = myShifts(page);
  await expect(shifts.getByRole('heading', { name: new RegExp(LUKAS_GIVES) })).toHaveCount(1);
  await expect(shifts.getByRole('heading', { name: new RegExp(MIA_GIVES) })).toHaveCount(0);
  await openPage(page, 'Requests', 'My requests');
  const done = page
    .getByRole('region', { name: 'Finished' })
    .getByRole('listitem')
    .filter({ hasText: 'Exchange with Lukas Wolf' });
  await expect(done.getByText(/^\W*Completed$/)).toBeVisible();
  await expect(done.getByText('You now work the shift you received.')).toBeVisible();
});

test("Lukas now works Mia's former overnight shift", async ({ page }) => {
  await logInToLindenhof(page, 'lukas@shiftswap.test');
  await openPage(page, 'My shifts', 'My shifts');
  const shifts = myShifts(page);
  await expect(shifts.getByRole('heading', { name: new RegExp(MIA_GIVES) })).toHaveCount(1);
  await expect(shifts.getByRole('heading', { name: new RegExp(LUKAS_GIVES) })).toHaveCount(0);
});
