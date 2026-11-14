import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { renderWithOrg } from '../../test-utils';
import { ExchangePicker } from './ExchangePicker';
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
const CHOOSE_BEN = /^Choose exchange with Ben, .*\d{2}:\d{2}–\d{2}:\d{2}( \(\+1\))?$/;
const SEND = 'Send exchange request';

function open(onDone = vi.fn(), onBack = vi.fn()) {
  const { container } = renderWithOrg(
    <ExchangePicker shift={myShift} onProposed={onDone} onBack={onBack} />,
  );
  return { onDone, onBack, container };
}

/** Pick Ben's shift and send the request from the review step. */
async function chooseAndSend() {
  await userEvent.click(await screen.findByRole('button', { name: CHOOSE_BEN }));
  await userEvent.click(screen.getByRole('button', { name: SEND }));
}

describe('ExchangePicker', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiSend.mockReset();
  });

  it('loads options for my shift and shows name, time, location and reason labels', async () => {
    apiFetch.mockResolvedValue([option()]);
    const { container: dialog } = open();
    expect(await within(dialog).findByText(/^Ben · Terrace$/)).toBeVisible();
    expect(apiFetch).toHaveBeenCalledWith('/api/v1/orgs/org-1/trades/options?shiftId=s1');
    expect(dialog).toHaveTextContent('Terrace');
    expect(dialog).toHaveTextContent(/\d{2}:\d{2}–\d{2}:\d{2}/);
    expect(dialog).toHaveTextContent('1 h more for you');
    expect(dialog).toHaveTextContent('Fits your preferred times');
    expect(dialog).not.toHaveTextContent(/€|pay|wage|tip/i);
  });

  it('reviews exactly which shifts change before anything is sent', async () => {
    apiFetch.mockResolvedValue([option()]);
    const { container } = open();
    await userEvent.click(await screen.findByRole('button', { name: CHOOSE_BEN }));
    expect(apiSend).not.toHaveBeenCalled();
    // The pressed button is gone: focus lands on the review step.
    await waitFor(() =>
      expect(screen.getByRole('group', { name: 'Review the exchange' })).toHaveFocus(),
    );
    expect(screen.getByText('You give')).toBeVisible();
    expect(screen.getByText('You get from Ben')).toBeVisible();
    expect(container).toHaveTextContent('Front');
    expect(container).toHaveTextContent('Terrace');
    expect(container).toHaveTextContent(/Ben has to accept, then a manager has to approve/);
    expect(container).toHaveTextContent(/you still work your own shift/i);
    await userEvent.click(screen.getByRole('button', { name: 'Back to options' }));
    expect(await screen.findByRole('button', { name: CHOOSE_BEN })).toBeVisible();
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('goes back to the exchange / give-away choice', async () => {
    apiFetch.mockResolvedValue([]);
    const { onBack } = open();
    await userEvent.click(await screen.findByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalled();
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
    expect(screen.queryByRole('button', { name: /choose/i })).not.toBeInTheDocument();
  });

  it('proposes the picked option and reports success', async () => {
    apiFetch.mockResolvedValue([option()]);
    apiSend.mockResolvedValue(trade());
    const { onDone } = open();
    await chooseAndSend();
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
    await chooseAndSend();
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
    await chooseAndSend();
    expect(await screen.findByRole('alert')).toHaveTextContent(/no longer works/i);
    expect(onDone).not.toHaveBeenCalled();
    // Back on the list, never silently turned into something else.
    expect(screen.queryByRole('button', { name: SEND })).not.toBeInTheDocument();
    await waitFor(() => expect(apiFetch.mock.calls.length).toBeGreaterThan(1));
  });
});
