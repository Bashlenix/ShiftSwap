import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { renderWithOrg } from '../../test-utils';
import { PreferenceGrid } from './PreferenceGrid';

const apiFetch = vi.hoisted(() => vi.fn());
const apiSend = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  apiFetch,
  apiSend,
}));

const PATH = '/api/v1/orgs/org-1/me/preferences';

function group(name: string) {
  return screen.getByRole('group', { name });
}
function radio(name: string, label: string) {
  return within(group(name)).getByRole('radio', { name: label });
}

describe('PreferenceGrid', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiSend.mockReset();
    apiFetch.mockResolvedValue({
      entries: [{ weekday: 1, slot: 'AFTERNOON', value: 'PREFERRED' }],
    });
    apiSend.mockResolvedValue({ entries: [] });
  });

  it('renders 21 labelled radio groups and 63 radios', async () => {
    renderWithOrg(<PreferenceGrid />);
    expect(await screen.findByRole('group', { name: 'Monday morning' })).toBeInTheDocument();
    expect(screen.getAllByRole('group')).toHaveLength(21);
    expect(screen.getAllByRole('radio')).toHaveLength(63);
    expect(screen.getByRole('heading', { name: 'Weekly preferences' })).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Morning (05–12)' })).toBeVisible();
    expect(screen.getByRole('rowheader', { name: 'Sunday' })).toBeVisible();
    expect(apiFetch).toHaveBeenCalledWith(PATH);
  });

  it('the corner cell is a column header reading "Day"', async () => {
    renderWithOrg(<PreferenceGrid />);
    await screen.findByRole('group', { name: 'Monday morning' });
    expect(screen.getByRole('columnheader', { name: 'Day' })).toBeInTheDocument();
  });

  it('"Try again" stays focusable while refetching and announces progress in a status region', async () => {
    apiFetch.mockReset();
    apiFetch.mockRejectedValueOnce(new Error('offline'));
    let resolve!: (v: unknown) => void;
    apiFetch.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    renderWithOrg(<PreferenceGrid />);
    const button = await screen.findByRole('button', { name: 'Try again' });
    await userEvent.click(button);
    await waitFor(() => expect(screen.getByText('Trying again…')).toBeInTheDocument());
    expect(screen.getByText('Trying again…').closest('[role="status"]')).not.toBeNull();
    // Focus is not lost, and the button is only aria-disabled (not natively disabled).
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    // A click while refetching is a no-op.
    await userEvent.click(button);
    expect(apiFetch).toHaveBeenCalledTimes(2);
    await act(async () => resolve({ entries: [] }));
    expect(await screen.findByRole('group', { name: 'Monday morning' })).toBeInTheDocument();
    expect(screen.queryByText('Trying again…')).toBeNull();
  });

  it('announces "Loading preferences…" in a status region on first load', async () => {
    apiFetch.mockReset();
    apiFetch.mockReturnValue(new Promise(() => {}));
    renderWithOrg(<PreferenceGrid />);
    expect(screen.getByText('Loading preferences…').closest('[role="status"]')).not.toBeNull();
  });

  it('re-announces the error when a retry fails again', async () => {
    apiFetch.mockReset();
    apiFetch.mockRejectedValueOnce(new Error('offline'));
    let reject!: (e: unknown) => void;
    apiFetch.mockReturnValueOnce(new Promise((_, r) => (reject = r)));
    renderWithOrg(<PreferenceGrid />);
    const first = await screen.findByRole('alert');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // The old alert is gone while retrying, so the next one is a fresh insertion.
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await act(async () => reject(new Error('still offline')));
    const second = await screen.findByRole('alert');
    expect(second).not.toBe(first);
    expect(second).toHaveTextContent('Could not load your preferences');
  });

  it('a load error offers "Try again", which refetches', async () => {
    apiFetch.mockReset();
    apiFetch.mockRejectedValueOnce(new Error('offline'));
    apiFetch.mockResolvedValue({ entries: [] });
    renderWithOrg(<PreferenceGrid />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your preferences');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('group', { name: 'Monday morning' })).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('selects from the server and defaults absent cells to Neutral', async () => {
    renderWithOrg(<PreferenceGrid />);
    await screen.findByRole('group', { name: 'Tuesday afternoon' });
    await waitFor(() => expect(radio('Tuesday afternoon', 'Preferred')).toBeChecked());
    expect(radio('Monday morning', 'Neutral')).toBeChecked();
  });

  it('keeps Save disabled until something changes', async () => {
    renderWithOrg(<PreferenceGrid />);
    await waitFor(() => expect(radio('Tuesday afternoon', 'Preferred')).toBeChecked());
    const save = screen.getByRole('button', { name: 'Save preferences' });
    expect(save).toBeDisabled();
    await userEvent.click(radio('Monday morning', 'Avoid'));
    expect(save).toBeEnabled();
    await userEvent.click(radio('Monday morning', 'Neutral'));
    expect(save).toBeDisabled();
  });

  it('sends only non-neutral cells, announces success and resets the baseline', async () => {
    const saved = {
      entries: [
        { weekday: 0, slot: 'MORNING', value: 'AVOID' },
        { weekday: 2, slot: 'EVENING', value: 'PREFERRED' },
      ],
    };
    apiSend.mockImplementation(async () => {
      apiFetch.mockResolvedValue(saved); // the refetch after invalidation sees the saved grid
      return saved;
    });
    renderWithOrg(<PreferenceGrid />);
    await waitFor(() => expect(radio('Tuesday afternoon', 'Preferred')).toBeChecked());
    await userEvent.click(radio('Wednesday evening', 'Preferred'));
    await userEvent.click(radio('Monday morning', 'Avoid'));
    await userEvent.click(radio('Tuesday afternoon', 'Neutral'));
    await userEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('PUT', PATH, {
        entries: [
          { weekday: 0, slot: 'MORNING', value: 'AVOID' },
          { weekday: 2, slot: 'EVENING', value: 'PREFERRED' },
        ],
      }),
    );
    expect(await screen.findByText('Preferences saved.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save preferences' })).toBeDisabled();
    expect(radio('Monday morning', 'Avoid')).toBeChecked();
  });

  it('shows the error in an alert and keeps the choices', async () => {
    apiSend.mockRejectedValue(new ApiError(500, null));
    renderWithOrg(<PreferenceGrid />);
    await waitFor(() => expect(radio('Tuesday afternoon', 'Preferred')).toBeChecked());
    await userEvent.click(radio('Monday morning', 'Avoid'));
    await userEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(radio('Monday morning', 'Avoid')).toBeChecked();
    expect(screen.getByRole('button', { name: 'Save preferences' })).toBeEnabled();
  });

  it('sends one PUT on a double click', async () => {
    let release: (v: unknown) => void = () => {};
    apiSend.mockReturnValue(new Promise((r) => (release = r)));
    renderWithOrg(<PreferenceGrid />);
    await waitFor(() => expect(radio('Tuesday afternoon', 'Preferred')).toBeChecked());
    await userEvent.click(radio('Monday morning', 'Avoid'));
    const save = screen.getByRole('button', { name: 'Save preferences' });
    await userEvent.dblClick(save);
    release({ entries: [{ weekday: 0, slot: 'MORNING', value: 'AVOID' }] });
    await screen.findByText('Preferences saved.');
    expect(apiSend).toHaveBeenCalledTimes(1);
  });

  it('keeps a choice made while the save is in flight', async () => {
    let release: (v: unknown) => void = () => {};
    apiSend.mockReturnValue(new Promise((r) => (release = r)));
    renderWithOrg(<PreferenceGrid />);
    await waitFor(() => expect(radio('Tuesday afternoon', 'Preferred')).toBeChecked());
    await userEvent.click(radio('Monday morning', 'Avoid'));
    await userEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    await userEvent.click(radio('Friday evening', 'Preferred'));
    const saved = {
      entries: [
        { weekday: 0, slot: 'MORNING', value: 'AVOID' },
        { weekday: 1, slot: 'AFTERNOON', value: 'PREFERRED' },
      ],
    };
    apiFetch.mockResolvedValue(saved);
    release(saved);
    await screen.findByText('Preferences saved.');
    expect(radio('Friday evening', 'Preferred')).toBeChecked();
    expect(screen.getByRole('button', { name: 'Save preferences' })).toBeEnabled();
  });
});
