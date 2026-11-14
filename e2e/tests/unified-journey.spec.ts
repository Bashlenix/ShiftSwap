import { expect, test, type Page } from '@playwright/test';
import {
  expectNoHorizontalScroll,
  expectNoSeriousAxeViolations,
  expectTouchTarget,
  logInToLindenhof,
  openPage,
} from './helpers';

// The employee journey through the unified shift actions, on a phone-sized screen. Runs in the
// chromium project after trade-flow.spec.ts (alphabetical order, one worker). It only asserts
// on what it creates itself and withdraws its give-away again, so the later projects
// (people-flow, csv-flow) see the same data as before. The tests depend on each other's order.
test.describe.configure({ mode: 'serial' });

const MOBILE = { width: 375, height: 800 };
/** The shift Anna gives away and takes back, as its card heading shows it (date and time). */
let shiftLabel = '';

function myShifts(page: Page) {
  return page.getByRole('list', { name: 'Your shifts in the next 14 days' });
}

async function asAnna(page: Page) {
  await page.setViewportSize(MOBILE);
  await logInToLindenhof(page, 'anna@shiftswap.test');
  await openPage(page, 'My shifts', 'My shifts');
}

test('Anna sees one action per shift and the two ways to change it', async ({ page }) => {
  await asAnna(page);
  const card = myShifts(page)
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: /^Change this shift/ }) })
    .first();
  await expect(card).toBeVisible();
  // One primary action per shift, nothing else to decide on the list.
  await expect(card.getByRole('button')).toHaveCount(1);
  await expectTouchTarget(card.getByRole('button', { name: /^Change this shift/ }));
  await expectNoHorizontalScroll(page);
  await expectNoSeriousAxeViolations(page);

  await card.getByRole('button', { name: /^Change this shift/ }).click();
  const choice = page.getByRole('dialog', { name: 'Change this shift' });
  await expect(choice).toContainText('The shift stays yours until a change is approved.');
  await expect(choice.getByRole('button', { name: 'Exchange', exact: true })).toBeVisible();
  await expect(choice.getByRole('button', { name: 'Give away', exact: true })).toBeVisible();

  // Looking at exchange options sends nothing, and going back keeps the choice open.
  await choice.getByRole('button', { name: 'Exchange', exact: true }).click();
  const exchange = page.getByRole('dialog', { name: 'Exchange this shift' });
  await expect(
    exchange
      .getByRole('button', { name: /^Choose exchange with / })
      .first()
      .or(exchange.getByText('No compatible exchanges right now')),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectNoSeriousAxeViolations(page);
  await exchange.getByRole('button', { name: 'Back' }).click();
  await page
    .getByRole('dialog', { name: 'Change this shift' })
    .getByRole('button', { name: 'Close' })
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^Change this shift/ })).toBeVisible();
});

test('Anna gives a shift away and still owns it while it is pending', async ({ page }) => {
  await asAnna(page);
  const first = myShifts(page)
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: /^Change this shift/ }) })
    .first();
  shiftLabel = (await first.getByRole('heading').textContent()) ?? '';
  expect(shiftLabel).not.toBe('');
  const card = myShifts(page)
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: shiftLabel, exact: true }) });

  await card.getByRole('button', { name: /^Change this shift/ }).click();
  await page
    .getByRole('dialog', { name: 'Change this shift' })
    .getByRole('button', { name: 'Give away', exact: true })
    .click();
  const confirm = page.getByRole('dialog', { name: 'Give this shift away' });
  await expect(confirm).toContainText('The shift stays yours until then.');
  await expect(confirm).toContainText('It is not guaranteed that someone takes it.');
  await expect(confirm).toContainText('Once approved, you have fewer scheduled hours.');
  await expectTouchTarget(confirm.getByRole('button', { name: 'Give shift away' }));
  await expectNoHorizontalScroll(page);
  await expectNoSeriousAxeViolations(page);
  await confirm.getByRole('button', { name: 'Give shift away' }).click();

  await expect(
    page.getByText(
      'Shift offered to your colleagues. It stays yours until a manager approves someone.',
    ),
  ).toBeVisible();
  // Still on her list, marked as pending, and no second request can be started on it.
  await expect(card.getByText('Offered to colleagues')).toBeVisible();
  await expect(card.getByRole('button', { name: /^Change this shift/ })).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^Withdraw offer/ })).toBeVisible();
});

test('Anna finds the pending give-away in My requests and withdraws it', async ({ page }) => {
  await asAnna(page);
  await page.getByRole('main').getByRole('link', { name: 'My requests', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'My requests' })).toBeVisible();

  const pending = page
    .getByRole('region', { name: 'In progress' })
    .getByRole('listitem')
    .filter({ hasText: 'Giving a shift away' })
    .filter({ hasText: shiftLabel });
  await expect(pending.getByText(/^\W*Awaiting (coworker|manager)$/)).toBeVisible();
  await expect(
    pending.getByText('You are still assigned to this shift until a manager approves.'),
  ).toBeVisible();
  const withdraw = pending.getByRole('button', { name: /^Withdraw give-away of / });
  await expectTouchTarget(withdraw);
  await expectNoHorizontalScroll(page);
  await expectNoSeriousAxeViolations(page);

  await withdraw.click();
  await expect(page.getByText('Give-away withdrawn. The shift stays yours.')).toBeVisible();
  const finished = page
    .getByRole('region', { name: 'Finished' })
    .getByRole('listitem')
    .filter({ hasText: 'Giving a shift away' })
    .filter({ hasText: shiftLabel });
  await expect(finished.getByText(/^\W*Cancelled$/).first()).toBeVisible();
  await expect(finished.getByText('This shift stayed yours.').first()).toBeVisible();

  // Back on My shifts the shift can be changed again.
  await openPage(page, 'My shifts', 'My shifts');
  await expect(
    myShifts(page)
      .getByRole('listitem')
      .filter({ has: page.getByRole('heading', { name: shiftLabel, exact: true }) })
      .getByRole('button', { name: /^Change this shift/ }),
  ).toBeVisible();
});

test('Find extra shifts is one tap away and old links still work', async ({ page }) => {
  await asAnna(page);
  await page.getByRole('main').getByRole('link', { name: 'Find extra shifts' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Find extra shifts' })).toBeVisible();
  await expect(
    page
      .getByRole('list', { name: 'Extra shifts you can take' })
      .or(page.getByText('No extra shifts right now.')),
  ).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await expectNoSeriousAxeViolations(page);

  // The former "My trades" address (used in older notification emails) lands on My requests.
  const orgPath = new URL(page.url()).pathname.match(/^\/orgs\/[^/]+/)![0];
  await page.goto(`${orgPath}/me/trades`);
  await expect(page.getByRole('heading', { level: 1, name: 'My requests' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${orgPath}/me/requests$`));
});

test('an employee gets no manager functions', async ({ page }) => {
  await asAnna(page);
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const name of ['Schedule', 'Offer review', 'Members', 'Audit', 'Settings'])
    await expect(nav.getByRole('link', { name })).toHaveCount(0);

  const orgPath = new URL(page.url()).pathname.match(/^\/orgs\/[^/]+/)![0];
  await page.goto(`${orgPath}/review`);
  await expect(page.getByText('Only managers can see this page.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Approve|Reject/ })).toHaveCount(0);
  // The server is the authority: the manager lists answer 403 for an employee.
  const orgId = orgPath.split('/')[2];
  for (const path of ['offers?scope=review', 'trades?scope=review']) {
    const res = await page.request.get(`/api/v1/orgs/${orgId}/${path}`);
    expect(res.status()).toBe(403);
  }
});
