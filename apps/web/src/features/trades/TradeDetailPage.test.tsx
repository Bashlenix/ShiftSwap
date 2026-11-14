import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithOrg } from '../../test-utils';
import { TradeDetailPage } from './TradeDetailPage';
import { hours, incoming, trade } from './test-fixtures';

const apiFetch = vi.hoisted(() => vi.fn());
const apiSend = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  apiFetch,
  apiSend,
}));

function renderDetail(t: unknown) {
  apiFetch.mockResolvedValue(t);
  apiSend.mockResolvedValue({});
  renderWithOrg(
    <Routes>
      <Route path="/me/trades/:tradeId" element={<TradeDetailPage />} />
    </Routes>,
    undefined,
    '/me/trades/t1',
  );
}

describe('TradeDetailPage', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiSend.mockReset();
  });

  it('shows both shifts and what each person gives', async () => {
    renderDetail(trade());
    expect(await screen.findByRole('heading', { name: 'You give' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'You get' })).toBeVisible();
    expect(screen.getByText('Front')).toBeVisible();
    expect(screen.getByText('Bar')).toBeVisible();
    expect(apiFetch).toHaveBeenCalledWith('/api/v1/orgs/org-1/trades/t1');
  });

  it('asks the counterparty to decide on a proposed trade and sends version on accept', async () => {
    renderDetail(incoming({ id: 't1', version: 9 }));
    expect(await screen.findByText(/Ben asked to exchange shifts with you/)).toBeVisible();
    expect(screen.getByText(/shifts do not change until a manager approves/i)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Accept exchange with Ben' }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/trades/t1/accept', {
        version: 9,
      }),
    );
  });

  it('moves focus to the result after withdrawing', async () => {
    renderDetail(trade());
    await userEvent.click(
      await screen.findByRole('button', { name: 'Withdraw exchange with Ben' }),
    );
    const message = await screen.findByText('Exchange withdrawn. Nothing was swapped.');
    await waitFor(() => expect(message.parentElement).toHaveFocus());
  });

  it('says it waits for the coworker when I proposed', async () => {
    renderDetail(trade());
    expect(await screen.findByText(/Waiting for Ben to accept or decline/)).toBeVisible();
  });

  it('says the shift is still mine while pending and links back to My requests', async () => {
    renderDetail(trade());
    expect(await screen.findByText('You are still assigned to your own shift.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Back to my requests' })).toHaveAttribute(
      'href',
      '/orgs/org-1/me/requests',
    );
  });

  it('tells the asked colleague it is their turn', async () => {
    renderDetail(incoming({ id: 't1' }));
    expect(await screen.findByText('Needs your answer')).toBeVisible();
  });

  it('offers a way to pick another option after a decline, without doing it for me', async () => {
    renderDetail(trade({ status: 'DECLINED', resolutionReason: 'DECLINED' }));
    expect(
      await screen.findByRole('link', { name: 'Choose another option in My shifts' }),
    ).toHaveAttribute('href', '/orgs/org-1/me/shifts');
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('says it waits for the manager after acceptance', async () => {
    renderDetail(trade({ status: 'PENDING_MANAGER_APPROVAL' }));
    expect(await screen.findByText(/Waiting for a manager to approve/)).toBeVisible();
  });

  it('explains an invalidated trade with its reason', async () => {
    renderDetail(trade({ status: 'INVALIDATED', resolutionReason: 'SHIFT_CHANGED' }));
    expect(await screen.findByText(/shift was changed/i)).toBeVisible();
    expect(screen.getByText(/nothing was swapped/i)).toBeVisible();
  });

  it('lets the counterparty withdraw their agreement while a manager decides', async () => {
    renderDetail(
      incoming({
        id: 't1',
        version: 5,
        status: 'PENDING_MANAGER_APPROVAL',
        counterpartyConsentedAt: hours(-1),
      }),
    );
    expect(
      screen.queryByRole('button', { name: 'Accept exchange with Ben' }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Withdraw my agreement to the exchange with Ben',
      }),
    );
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/trades/t1/decline', {
        version: 5,
      }),
    );
    expect(await screen.findByText('Agreement withdrawn. Nothing was swapped.')).toBeVisible();
  });

  it('does not offer the initiator a withdraw-agreement button', async () => {
    renderDetail(trade({ status: 'PENDING_MANAGER_APPROVAL', counterpartyConsentedAt: hours(-1) }));
    expect(await screen.findByRole('button', { name: 'Withdraw exchange with Ben' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Withdraw my agreement/ })).not.toBeInTheDocument();
  });

  it('shows a manager who is not a party a neutral view without actions', async () => {
    renderDetail(
      trade({
        status: 'PENDING_MANAGER_APPROVAL',
        initiatorMembershipId: 'mem-2',
        initiatorName: 'Ana',
        counterpartyMembershipId: 'mem-3',
        counterpartyName: 'Ben',
        counterpartyConsentedAt: hours(-1),
      }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Exchange between Ana and Ben' }),
    ).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Ana gives' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Ben gives' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'You give' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'You get' })).not.toBeInTheDocument();
    expect(screen.queryByText(/your shift/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows not-found copy when the trade is missing', async () => {
    apiFetch.mockRejectedValue(new Error('x'));
    renderWithOrg(
      <Routes>
        <Route path="/me/trades/:tradeId" element={<TradeDetailPage />} />
      </Routes>,
      undefined,
      '/me/trades/t1',
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load/i);
  });
});
