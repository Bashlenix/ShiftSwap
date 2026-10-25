import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { logInToLindenhof, openPage } from './helpers';

// Runs in the chromium-csv project, which depends on chromium-people (see playwright.config.ts),
// so it starts after people-flow.spec.ts against the same seeded demo data. The tests in this
// file depend on each other's order. The sample files never touch Mia (E-005), who people-flow
// deactivates.
test.describe.configure({ mode: 'serial' });

const demoFile = (name: string) =>
  fileURLToPath(new URL(`../../docs/demo/${name}`, import.meta.url));

const SHIFT_HEADER =
  'external_id,date,start,end,required_skills,assignee_external_id,location,notes';

// Two shifts for Lukas (E-004) on the same day. The second starts before the first ends.
const OVERLAPPING_SHIFTS = `${SHIFT_HEADER}
T-9001,2030-07-02,08:00,12:00,Barista,E-004,Counter,First
T-9002,2030-07-02,10:00,14:00,Barista,E-004,Counter,Second
`;
const FIXED_SHIFTS = OVERLAPPING_SHIFTS.replace('10:00,14:00', '12:00,16:00');

async function expectNoSeriousAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? '')),
  ).toEqual([]);
}

function section(page: Page, title: string) {
  return page.getByRole('region', { name: title });
}

test('Tom imports the sample members and Nina gets an invite', async ({ page }) => {
  await logInToLindenhof(page, 'tom@shiftswap.test');
  await openPage(page, 'Import / Export', 'Import / Export');

  const members = section(page, 'Import members');
  await members.getByLabel('CSV file').setInputFiles(demoFile('members.csv'));
  await members.getByRole('button', { name: 'Check file' }).click();
  // Nina and Felix are new. Anna is already in the seed with an external id.
  await expect(members.getByRole('status')).toHaveText(
    /^2 to create · [01] to update · [01] unchanged$/,
  );
  await expect(members.getByRole('table', { name: 'Problems in this file' })).toHaveCount(0);
  await members.getByRole('button', { name: 'Import' }).click();
  await expect(members.getByRole('status')).toHaveText(/^Imported: 2 created, [01] updated\.$/);
  await expectNoSeriousAxeViolations(page);

  // Importing the same file again changes nothing.
  await members.getByLabel('CSV file').setInputFiles(demoFile('members.csv'));
  await members.getByRole('button', { name: 'Check file' }).click();
  await expect(members.getByRole('status')).toHaveText('0 to create · 0 to update · 3 unchanged');

  await openPage(page, 'Members', 'Members');
  await page.getByRole('searchbox', { name: 'Search members' }).fill('nina');
  await expect(page.getByRole('row').filter({ hasText: 'Nina Roth' })).toHaveCount(1);

  // swap-flow clears Mailpit earlier, so the invite mail can only come from this test.
  await expect(async () => {
    const search = await page.request.get(
      `/mailpit/api/v1/search?query=${encodeURIComponent('to:nina@shiftswap.test')}`,
    );
    expect(search.ok()).toBe(true);
    const found = (await search.json()) as { messages?: { ID: string }[] };
    expect(found.messages?.length ?? 0).toBeGreaterThan(0);
    // It is the invite mail: the message carries an /invites/<token> link.
    const message = await page.request.get(`/mailpit/api/v1/message/${found.messages![0].ID}`);
    expect(message.ok()).toBe(true);
    const body = (await message.json()) as { Subject?: string; Text?: string; HTML?: string };
    expect(`${body.Text ?? ''}\n${body.HTML ?? ''}`).toMatch(/\/invites\/[\w-]+/);
  }).toPass({ timeout: 20_000, intervals: [500, 1000, 2000] });
});

test('Tom imports the sample shifts', async ({ page }) => {
  await logInToLindenhof(page, 'tom@shiftswap.test');
  await openPage(page, 'Import / Export', 'Import / Export');

  const shifts = section(page, 'Import shifts');
  await shifts.getByLabel('CSV file').setInputFiles(demoFile('shifts.csv'));
  await shifts.getByRole('button', { name: 'Check file' }).click();
  // S-2001 and S-2002 are new, S-1007 is a seeded shift that moves.
  await expect(shifts.getByRole('status')).toHaveText('2 to create · 1 to update · 0 unchanged');
  await shifts.getByRole('button', { name: 'Import' }).click();
  await expect(shifts.getByRole('status')).toHaveText('Imported: 2 created, 1 updated.');
});

test('Tom sees OVERLAP for an overlapping row, fixes the file and imports it', async ({ page }) => {
  await logInToLindenhof(page, 'tom@shiftswap.test');
  await openPage(page, 'Import / Export', 'Import / Export');

  const shifts = section(page, 'Import shifts');
  await shifts.getByLabel('CSV file').setInputFiles({
    name: 'overlap.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(OVERLAPPING_SHIFTS),
  });
  await shifts.getByRole('button', { name: 'Check file' }).click();
  const problems = shifts.getByRole('table', { name: 'Problems in this file' });
  const row = problems.getByRole('row').filter({ hasText: 'This shift overlaps another shift' });
  await expect(row).toHaveCount(1);
  // Line 3 is the second data row (the header is line 1).
  await expect(row.getByRole('cell').first()).toHaveText('3');
  await expect(shifts.getByRole('button', { name: 'Import' })).toBeDisabled();
  await expectNoSeriousAxeViolations(page);

  await shifts.getByLabel('CSV file').setInputFiles({
    name: 'fixed.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(FIXED_SHIFTS),
  });
  await shifts.getByRole('button', { name: 'Check file' }).click();
  await expect(shifts.getByRole('status')).toHaveText('2 to create · 0 to update · 0 unchanged');
  await expect(problems).toHaveCount(0);
  await shifts.getByRole('button', { name: 'Import' }).click();
  await expect(shifts.getByRole('status')).toHaveText('Imported: 2 created, 0 updated.');
});

test('Tom exports shifts as a CSV file', async ({ page }) => {
  await logInToLindenhof(page, 'tom@shiftswap.test');
  await openPage(page, 'Import / Export', 'Import / Export');

  const exporter = section(page, 'Export shifts');
  await exporter.getByLabel('From').fill('2030-06-10');
  await exporter.getByLabel('To').fill('2030-07-31');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    exporter.getByRole('button', { name: 'Download CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('shifts-2030-06-10-to-2030-07-31.csv');
  const lines = (await readFile((await download.path())!, 'utf8')).trim().split(/\r?\n/);
  expect(lines[0].replace(/^﻿/, '')).toBe(SHIFT_HEADER);
  expect(lines.length).toBeGreaterThan(1);
  expect(lines.some((line) => line.startsWith('S-2001,2030-06-11,08:00,14:00,'))).toBe(true);
  expect(lines.some((line) => line.startsWith('T-9002,2030-07-02,12:00,16:00,'))).toBe(true);
  await expectNoSeriousAxeViolations(page);
});
