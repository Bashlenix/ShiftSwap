import { expect, test } from '@playwright/test';
import {
  expectNoHorizontalScroll,
  expectNoSeriousAxeViolations,
  logInToLindenhof,
  openPage,
} from './helpers';

test('Anna saves a preference and it survives a reload', async ({ page }) => {
  await logInToLindenhof(page, 'anna@shiftswap.test');
  await openPage(page, 'Availability', 'Availability');
  await expect(page.getByText('Loading…')).toHaveCount(0);

  const group = page.getByRole('group', { name: 'Wednesday evening' });
  await group.getByRole('radio', { name: 'Preferred' }).check();
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await expect(page.getByText('Preferences saved.')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Availability' })).toBeVisible();
  await expect(
    page
      .getByRole('group', { name: 'Wednesday evening' })
      .getByRole('radio', { name: 'Preferred' }),
  ).toBeChecked();

  await expectNoSeriousAxeViolations(page);
});

test('Availability, My shifts, My requests and Find extra shifts fit a 320 px screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await logInToLindenhof(page, 'anna@shiftswap.test');
  for (const [nav, heading] of [
    ['Availability', 'Availability'],
    ['My shifts', 'My shifts'],
    ['My requests', 'My requests'],
    ['Find extra shifts', 'Find extra shifts'],
  ]) {
    await openPage(page, nav, heading);
    await expect(page.getByText('Loading…')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  }
});
