import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { renderWithOrg } from '../../test-utils';
import { ExchangeDialog } from './ExchangeDialog';
import { option, trade, tradeShift } from './test-fixtures';

const apiFetch = vi.hoisted(() => vi.fn());
const apiSend = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  apiFetch,
  apiSend,
}));

const myShift = {
  ...tradeShift('s1', 48),
  assignedMembershipId: 'mem-1',
  notes: null,
  version: 1,
  openOfferId: null,
};

/** The name carries the shift time, so options from the same person stay distinguishable. */
const PROPOSE_BEN = /^Propose exchange with Ben, .*\d{2}:\d{2}–\d{2}:\d{2}( \(\+1\))?$/;

function open(onDone = vi.fn(), onClose = vi.fn()) {
  renderWithOrg(<ExchangeDialog shift={myShift} onClose={onClose} onProposed={onDone} />);
  return { onDone, onClose };
}

describe('ExchangeDialog', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiSend.mockReset();
  });

  it('loads options for my shift and shows name, time, location and reason labels', async () => {
    apiFetch.mockResolvedValue([option()]);
    open();
    const dialog = await screen.findByRole('dialog', { name: /exchange/i });
    expect(await within(dialog).findByText('Ben')).toBeVisible();
    expect(apiFetch).toHaveBeenCalledWith('/api/v1/orgs/org-1/trades/options?shiftId=s1');
    expect(dialog).toHaveTextContent('Terrace');
    expect(dialog).toHaveTextContent(/\d{2}:\d{2}–\d{2}:\d{2}/);
    expect(dialog).toHaveTextContent('1 h more for you');
    expect(dialog).toHaveTextContent('Fits your preferred times');
    expect(dialog).not.toHaveTextContent(/€|pay|wage|tip/i);
  });

  it('states acceptance and manager approval are needed and my shift stays until then', async () => {
    apiFetch.mockResolvedValue([option()]);
    open();
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/colleague must accept/i);
    expect(dialog).toHaveTextContent(/manager must approve/i);
    expect(dialog).toHaveTextContent(/your shift does not change until then/i);
  });

  it('shows a loading state, then the empty state', async () => {
    apiFetch.mockResolvedValue([]);
    open();
    expect(await screen.findByText('Loading…')).toBeVisible();
    expect(await screen.findByText('No compatible exchanges right now')).toBeVisible();
  });

  it('shows an error state without offering anything', async () => {
    apiFetch.mockRejectedValue(new Error('boom'));
    open();
    expect(await screen.findByText(/could not load exchange options/i)).toBeVisible();
    expect(screen.queryByRole('button', { name: /propose/i })).not.toBeInTheDocument();
  });

  it('proposes the picked option and reports success', async () => {
    apiFetch.mockResolvedValue([option()]);
    apiSend.mockResolvedValue(trade());
    const { onDone } = open();
    await userEvent.click(await screen.findByRole('button', { name: PROPOSE_BEN }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/trades', {
        myShiftId: 's1',
        theirShiftId: 's9',
      }),
    );
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.stringContaining('Ben')));
  });

  it('does not refetch the options of a shift it just proposed (they would answer 409)', async () => {
    apiFetch.mockResolvedValue([option()]);
    apiSend.mockResolvedValue(trade());
    const { onDone } = open();
    await userEvent.click(await screen.findByRole('button', { name: PROPOSE_BEN }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const optionCalls = apiFetch.mock.calls.filter(([url]) => String(url).includes('/options'));
    expect(optionCalls).toHaveLength(1);
  });

  it('maps TRADE_INELIGIBLE to plain copy, stays open and refetches options', async () => {
    apiFetch.mockResolvedValue([option()]);
    apiSend.mockRejectedValue(
      new ApiError(422, { error: { code: 'TRADE_INELIGIBLE', message: 'x' } }),
    );
    const { onDone } = open();
    await userEvent.click(await screen.findByRole('button', { name: PROPOSE_BEN }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/no longer works/i);
    expect(onDone).not.toHaveBeenCalled();
    await waitFor(() => expect(apiFetch.mock.calls.length).toBeGreaterThan(1));
  });
});
