import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { MANAGER_ORG, renderWithOrg } from '../../test-utils';
import { ImportSection } from './ImportSection';

const apiSendText = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  apiSendText,
}));

const clean = {
  dryRun: true,
  counts: { create: 2, update: 1, unchanged: 3 },
  errors: [],
  warnings: [],
};
const row = (over = {}) => ({
  row: 3,
  column: 'email',
  code: 'EMAIL_TAKEN',
  message: 'server text',
  ...over,
});

/** Choose a file and wait until its text has been read (Check file becomes available). */
async function choose(input: HTMLElement, file: File) {
  await userEvent.upload(input as HTMLInputElement, file);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check file' })).toBeEnabled());
}

const csv = (text: string, name = 'm.csv') => new File([text], name, { type: 'text/csv' });

function setup(entity: 'members' | 'shifts' = 'members') {
  renderWithOrg(<ImportSection entity={entity} />, MANAGER_ORG);
  const input = screen.getByLabelText('CSV file');
  const check = screen.getByRole('button', { name: 'Check file' });
  const imp = screen.getByRole('button', { name: 'Import' });
  return { input, check, imp };
}

describe('ImportSection', () => {
  beforeEach(() => {
    apiSendText.mockReset();
  });

  it('titles the section and labels the file input', () => {
    const { input } = setup('shifts');
    expect(screen.getByRole('heading', { name: 'Import shifts' })).toBeVisible();
    expect(input).toHaveAttribute('accept', '.csv,text/csv');
    expect(screen.getByRole('link', { name: 'Download shift template' })).toBeVisible();
  });

  it('keeps Import disabled before a check', async () => {
    const { input, check, imp } = setup();
    expect(imp).toBeDisabled();
    expect(check).toBeDisabled();
    await choose(input, csv('a'));
    expect(imp).toBeDisabled();
  });

  it('sends the text to the dry-run url and enables Import after a clean check', async () => {
    apiSendText.mockResolvedValue(clean);
    const { input, check, imp } = setup();
    await choose(input, csv('a,b\n1,2\n'));
    await userEvent.click(check);
    expect(apiSendText).toHaveBeenCalledWith(
      'POST',
      '/api/v1/orgs/org-1/imports/members?dryRun=true',
      'a,b\n1,2\n',
    );
    expect(await screen.findByText('2 to create · 1 to update · 3 unchanged')).toBeVisible();
    expect(imp).toBeEnabled();
  });

  it('stays disabled and shows the table when the check finds errors', async () => {
    apiSendText.mockResolvedValue({
      ...clean,
      errors: [row(), { row: 0, column: null, code: 'MISSING_COLUMN', message: 's' }],
    });
    const { input, check, imp } = setup();
    await choose(input, csv('x'));
    await userEvent.click(check);
    const table = await screen.findByRole('table', { name: 'Problems in this file' });
    for (const h of ['Line', 'Column', 'Problem'])
      expect(within(table).getByRole('columnheader', { name: h })).toBeVisible();
    const rows = within(table).getAllByRole('row');
    expect(within(rows[1]).getByText('3')).toBeVisible();
    expect(within(rows[1]).getByText('email')).toBeVisible();
    expect(within(rows[1]).queryByText('server text')).toBeNull();
    expect(imp).toBeDisabled();
  });

  it('lists warnings under "Check these rows"', async () => {
    apiSendText.mockResolvedValue({
      ...clean,
      warnings: [{ row: 4, code: 'POSSIBLE_DUPLICATE', message: 'w' }],
    });
    const { input, check } = setup();
    await choose(input, csv('x'));
    await userEvent.click(check);
    expect(await screen.findByRole('heading', { name: 'Check these rows' })).toBeVisible();
    expect(screen.getByRole('list', { name: 'Check these rows' })).toHaveTextContent('Line 4');
  });

  it('resets when a new file is chosen', async () => {
    apiSendText.mockResolvedValue(clean);
    const { input, check, imp } = setup();
    await choose(input, csv('one'));
    await userEvent.click(check);
    await waitFor(() => expect(imp).toBeEnabled());
    await choose(input, csv('two', 'n.csv'));
    await waitFor(() => expect(imp).toBeDisabled());
    expect(screen.queryByText(/to create/)).toBeNull();
  });

  it('does not enable Import if the file changed while the check was running', async () => {
    let resolve!: (v: unknown) => void;
    apiSendText.mockReturnValue(new Promise((r) => (resolve = r)));
    const { input, check, imp } = setup();
    await choose(input, csv('one'));
    await userEvent.click(check);
    await userEvent.upload(input as HTMLInputElement, csv('two', 'n.csv'));
    await act(async () => resolve(clean));
    expect(imp).toBeDisabled();
  });

  it('applies the same text and shows the success status', async () => {
    apiSendText.mockResolvedValueOnce(clean).mockResolvedValueOnce({
      ...clean,
      dryRun: false,
      counts: { create: 2, update: 1, unchanged: 3 },
    });
    const { input, check, imp } = setup();
    await choose(input, csv('same'));
    await userEvent.click(check);
    await waitFor(() => expect(imp).toBeEnabled());
    await userEvent.click(imp);
    expect(apiSendText).toHaveBeenLastCalledWith(
      'POST',
      '/api/v1/orgs/org-1/imports/members?dryRun=false',
      'same',
    );
    expect(await screen.findByText('Imported: 2 created, 1 updated.')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Imported: 2 created, 1 updated.');
    expect(imp).toBeDisabled();
  });

  it('sends one request on a double click', async () => {
    let resolve!: (v: unknown) => void;
    apiSendText.mockResolvedValueOnce(clean).mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const { input, check, imp } = setup();
    await choose(input, csv('same'));
    await userEvent.click(check);
    await waitFor(() => expect(imp).toBeEnabled());
    await act(async () => {
      fireEvent.click(imp);
      fireEvent.click(imp);
    });
    expect(apiSendText).toHaveBeenCalledTimes(2);
    await act(async () => resolve({ ...clean, dryRun: false }));
  });

  it('shows the rows of a 422 on apply and disables Import', async () => {
    apiSendText.mockResolvedValueOnce(clean).mockRejectedValueOnce(
      new ApiError(422, {
        error: { code: 'IMPORT_INVALID', message: 'm', details: { rows: [row({ row: 7 })] } },
      }),
    );
    const { input, check, imp } = setup();
    await choose(input, csv('same'));
    await userEvent.click(check);
    await waitFor(() => expect(imp).toBeEnabled());
    await userEvent.click(imp);
    const table = await screen.findByRole('table', { name: 'Problems in this file' });
    expect(within(table).getByText('7')).toBeVisible();
    expect(imp).toBeDisabled();
  });

  it('shows rows for a too-large file on check', async () => {
    const err = new ApiError(422, {
      error: {
        code: 'IMPORT_INVALID',
        message: 'm',
        details: { rows: [{ row: 0, column: null, code: 'FILE_TOO_LARGE', message: 'm' }] },
      },
    });
    apiSendText.mockImplementation(() => Promise.reject(err));
    const { input, check } = setup();
    await choose(input, csv('x'));
    await userEvent.click(check);
    expect(await screen.findByText(/larger than 1 MB/)).toBeVisible();
  });

  it('announces other failures', async () => {
    const err = new ApiError(429, { error: { code: 'RATE_LIMITED', message: 'm' } });
    apiSendText.mockImplementation(() => Promise.reject(err));
    const { input, check } = setup();
    await choose(input, csv('x'));
    await userEvent.click(check);
    expect(await screen.findByText(/Too many requests/)).toBeVisible();
  });

  it('keeps the clean check and Import enabled after a non-422 apply failure', async () => {
    apiSendText
      .mockResolvedValueOnce(clean)
      .mockRejectedValueOnce(new ApiError(429, { error: { code: 'RATE_LIMITED', message: 'm' } }));
    const { input, check, imp } = setup();
    await choose(input, csv('same'));
    await userEvent.click(check);
    await waitFor(() => expect(imp).toBeEnabled());
    await userEvent.click(imp);
    expect(await screen.findByText(/Too many requests/)).toBeVisible();
    expect(imp).toBeEnabled();
    expect(screen.getByText('2 to create · 1 to update · 3 unchanged')).toBeVisible();
  });

  it('disables the file input while an import is in flight', async () => {
    let resolve!: (v: unknown) => void;
    apiSendText.mockResolvedValueOnce(clean).mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const { input, check, imp } = setup();
    await choose(input, csv('same'));
    await userEvent.click(check);
    await waitFor(() => expect(imp).toBeEnabled());
    await userEvent.click(imp);
    expect(input).toBeDisabled();
    await act(async () => resolve({ ...clean, dryRun: false }));
    expect(await screen.findByText('Imported: 2 created, 1 updated.')).toBeVisible();
    expect(input).toBeEnabled();
  });

  it('keeps role="alert" out of the aria-live region', async () => {
    const err = new ApiError(429, { error: { code: 'RATE_LIMITED', message: 'm' } });
    apiSendText.mockImplementation(() => Promise.reject(err));
    const { input, check } = setup();
    await choose(input, csv('x'));
    await userEvent.click(check);
    await screen.findByText(/Too many requests/);
    expect(document.querySelector('[aria-live] [role="alert"]')).toBeNull();
  });

  it('requires a new check when the same name has different content', async () => {
    apiSendText.mockResolvedValue(clean);
    const { input, check, imp } = setup();
    await choose(input, csv('one', 'same.csv'));
    await userEvent.click(check);
    await waitFor(() => expect(imp).toBeEnabled());
    await choose(input, csv('two', 'same.csv'));
    await waitFor(() => expect(imp).toBeDisabled());
    expect(screen.queryByText(/to create/)).toBeNull();
  });

  it('shows an error when the file cannot be read', async () => {
    const spy = vi.spyOn(FileReader.prototype, 'readAsText').mockImplementation(function (
      this: FileReader,
    ) {
      queueMicrotask(() => this.onerror?.(new ProgressEvent('error') as never));
    });
    const { input, check } = setup();
    await userEvent.upload(input as HTMLInputElement, csv('x'));
    expect(await screen.findByText('Could not read this file. Please try again.')).toBeVisible();
    expect(check).toBeDisabled();
    spy.mockRestore();
  });
});
