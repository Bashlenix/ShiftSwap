import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { renderWithOrg } from '../../test-utils';
import { MyTradesPage } from './MyTradesPage';
import { incoming, trade } from './test-fixtures';

const apiFetch = vi.hoisted(() => vi.fn());
const apiSend = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  apiFetch,
  apiSend,
}));

function setup(trades: unknown[]) {
  apiFetch.mockResolvedValue(trades);
  apiSend.mockResolvedValue({});
}

describe('MyTradesPage', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiSend.mockReset();
  });

  it('splits waiting-for-you, sent and history', async () => {
    setup([
      incoming(),
      trade({ id: 't3' }),
      trade({ id: 't4', status: 'DECLINED', resolutionReason: 'DECLINED' }),
    ]);
    renderWithOrg(<MyTradesPage />);
    const waiting = await screen.findByRole('region', { name: 'Waiting for you' });
    expect(within(waiting).getByRole('button', { name: 'Accept exchange with Ben' })).toBeVisible();
    expect(
      within(waiting).getByRole('button', { name: 'Decline exchange with Ben' }),
    ).toBeVisible();
    const sent = screen.getByRole('region', { name: 'Sent' });
    expect(within(sent).getByRole('button', { name: 'Withdraw exchange with Ben' })).toBeVisible();
    const history = screen.getByRole('region', { name: 'History' });
    expect(within(history).getByText('Declined')).toBeVisible();
    expect(apiFetch).toHaveBeenCalledWith('/api/v1/orgs/org-1/trades?scope=mine');
  });

  it('accept and decline send the trade version', async () => {
    setup([incoming({ version: 7 })]);
    renderWithOrg(<MyTradesPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Accept exchange with Ben' }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/trades/t2/accept', {
        version: 7,
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Decline exchange with Ben' }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/trades/t2/decline', {
        version: 7,
      }),
    );
  });

  it('withdraw sends the version', async () => {
    setup([trade({ version: 3 })]);
    renderWithOrg(<MyTradesPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Withdraw exchange with Ben' }),
    );
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/trades/t1/cancel', {
        version: 3,
      }),
    );
  });

  it('shows the location of both shifts so the exact proposal is visible', async () => {
    setup([incoming()]);
    renderWithOrg(<MyTradesPage />);
    const waiting = await screen.findByRole('region', { name: 'Waiting for you' });
    expect(within(waiting).getByText('Front')).toBeVisible();
    expect(within(waiting).getByText('Bar')).toBeVisible();
  });

  it('lets the initiator withdraw while waiting for a manager', async () => {
    setup([trade({ status: 'PENDING_MANAGER_APPROVAL' })]);
    renderWithOrg(<MyTradesPage />);
    const sent = await screen.findByRole('region', { name: 'Sent' });
    expect(within(sent).getByRole('button', { name: 'Withdraw exchange with Ben' })).toBeVisible();
  });

  it('disables the action buttons while a request is pending', async () => {
    setup([incoming()]);
    apiSend.mockReturnValue(new Promise(() => {}));
    renderWithOrg(<MyTradesPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Accept exchange with Ben' }));
    expect(screen.getByRole('button', { name: 'Accept exchange with Ben' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Decline exchange with Ben' })).toBeDisabled();
  });

  it('moves focus to the result after an action succeeds', async () => {
    setup([incoming()]);
    renderWithOrg(<MyTradesPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Decline exchange with Ben' }));
    const message = await screen.findByText('Declined. Nothing was swapped.');
    await waitFor(() => expect(message.parentElement).toHaveFocus());
  });

  it('shows the mapped message and refetches on TRADE_CONFLICT', async () => {
    setup([incoming()]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'TRADE_CONFLICT', message: 'x' } }),
    );
    renderWithOrg(<MyTradesPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Accept exchange with Ben' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed|no longer available/i);
    await waitFor(() => expect(apiFetch.mock.calls.length).toBeGreaterThan(1));
  });

  it('says the exchange was already handled on INVALID_TRANSITION and refetches', async () => {
    setup([incoming()]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'INVALID_TRANSITION', message: 'x' } }),
    );
    renderWithOrg(<MyTradesPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Accept exchange with Ben' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This exchange was already handled. The page has been refreshed.',
    );
    await waitFor(() => expect(apiFetch.mock.calls.length).toBeGreaterThan(1));
  });

  it('shows the empty state', async () => {
    setup([]);
    renderWithOrg(<MyTradesPage />);
    expect(await screen.findByText('You have no exchanges.')).toBeVisible();
  });

  it('shows an error when loading fails', async () => {
    apiFetch.mockRejectedValue(new Error('x'));
    renderWithOrg(<MyTradesPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load/i);
  });
});
