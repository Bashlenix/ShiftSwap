import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { logInToLindenhof, openPage } from './helpers';

// Runs in the chromium project, before people-flow. swap-flow may add rows for Tom, so the
// badge is compared with the count read just before the click, never with a fixed number.

test('Tom sees named notifications and marks one as read', async ({ page }) => {
  await logInToLindenhof(page, 'tom@shiftswap.test');
  const nav = page.getByRole('navigation', { name: 'Main' });
  const badge = nav.getByRole('link', { name: /^Notifications \(\d+\)$/ });
  await expect(badge).toBeVisible();
  await openPage(page, 'Notifications', 'Notifications');

  const row = page
    .getByRole('listitem')
    .filter({ hasText: /Lukas Wolf accepted Anna Schmidt's offer for / });
  await expect(row).toHaveCount(1);
  await expect(row.getByText('New', { exact: true })).toBeVisible();

  const unread = async () => Number(/\((\d+)\)/.exec((await badge.textContent()) ?? '')![1]);
  const before = await unread();

  await row
    .getByRole('button', { name: /^Mark as read: Lukas Wolf accepted Anna Schmidt's/ })
    .click();
  await expect(page.getByText('Marked as read.')).toBeVisible();
  await expect(row.getByText('New', { exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: /^Mark as read/ })).toHaveCount(0);

  if (before === 1) {
    await expect(nav.getByRole('link', { name: /^Notifications \(/ })).toHaveCount(0);
  } else {
    await expect(nav.getByRole('link', { name: `Notifications (${before - 1})` })).toBeVisible();
  }

  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? '')),
  ).toEqual([]);
});
