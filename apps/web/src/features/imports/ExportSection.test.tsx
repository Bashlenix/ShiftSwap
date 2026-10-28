import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { ApiError } from '../../lib/api';
import { MANAGER_ORG, renderWithOrg } from '../../test-utils';
import { ExportSection } from './ExportSection';

const apiFetchBlob = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  apiFetchBlob,
}));

// The machine runs in UTC, the org in Berlin: the default week must follow the org.
process.env.TZ = 'UTC';

describe('ExportSection', () => {
  let click: MockInstance;
  const anchor = () => click.mock.contexts[0] as HTMLAnchorElement;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-25T23:30:00Z') });
    apiFetchBlob.mockReset();
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('defaults to the org-zone week: Sunday 23:30 UTC is already Monday in Berlin', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('UTC');
    expect(MANAGER_ORG.timezone).toBe('Europe/Berlin');
    renderWithOrg(<ExportSection />, MANAGER_ORG);
    expect(screen.getByRole('heading', { name: 'Export shifts' })).toBeVisible();
    expect(screen.getByLabelText('From')).toHaveValue('2026-10-26');
    expect(screen.getByLabelText('To')).toHaveValue('2026-11-01');
  });

  it('fetches the range and downloads with the server filename', async () => {
    apiFetchBlob.mockResolvedValue({ blob: new Blob(['x']), filename: 'srv.csv' });
    renderWithOrg(<ExportSection />, MANAGER_ORG);
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(apiFetchBlob).toHaveBeenCalledWith(
      '/api/v1/orgs/org-1/exports/shifts?from=2026-10-26&to=2026-11-01',
    );
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(anchor().download).toBe('srv.csv');
    expect(anchor().href).toBe('blob:x');
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x'));
  });

  it('revokes the URL in a deferred callback, not synchronously after the click', async () => {
    apiFetchBlob.mockResolvedValue({ blob: new Blob(['x']), filename: 'srv.csv' });
    const deferred: (() => void)[] = [];
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === 0 && String(fn).includes('revokeObjectURL')) {
        deferred.push(fn);
        return 0 as never;
      }
      return real(fn, ms);
    }) as never);
    renderWithOrg(<ExportSection />, MANAGER_ORG);
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    await waitFor(() => expect(deferred).toHaveLength(1));
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    deferred[0]();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x');
  });

  it('revokes the URL even when the click throws', async () => {
    apiFetchBlob.mockResolvedValue({ blob: new Blob(['x']), filename: 'srv.csv' });
    click.mockImplementation(() => {
      throw new Error('blocked');
    });
    renderWithOrg(<ExportSection />, MANAGER_ORG);
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x'));
  });

  it('falls back to a generated filename', async () => {
    apiFetchBlob.mockResolvedValue({ blob: new Blob(['x']), filename: null });
    renderWithOrg(<ExportSection />, MANAGER_ORG);
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(anchor().download).toBe('shifts-2026-10-26-to-2026-11-01.csv');
  });

  it('sends one request on a double click', async () => {
    let resolve!: (v: unknown) => void;
    apiFetchBlob.mockReturnValue(new Promise((r) => (resolve = r)));
    renderWithOrg(<ExportSection />, MANAGER_ORG);
    await userEvent.dblClick(screen.getByRole('button', { name: 'Download CSV' }));
    expect(apiFetchBlob).toHaveBeenCalledTimes(1);
    resolve({ blob: new Blob(['x']), filename: null });
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
  });

  it('announces a failure', async () => {
    apiFetchBlob.mockRejectedValue(
      new ApiError(400, { error: { code: 'VALIDATION_FAILED', message: 'm', details: {} } }),
    );
    renderWithOrg(<ExportSection />, MANAGER_ORG);
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(click).not.toHaveBeenCalled();
  });

  it('refuses a range that ends before it starts', async () => {
    renderWithOrg(<ExportSection />, MANAGER_ORG);
    await userEvent.clear(screen.getByLabelText('To'));
    await userEvent.type(screen.getByLabelText('To'), '2026-10-01');
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('before');
    expect(apiFetchBlob).not.toHaveBeenCalled();
  });
});
