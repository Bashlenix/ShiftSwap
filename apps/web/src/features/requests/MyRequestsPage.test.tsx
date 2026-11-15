import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { renderWithOrg } from '../../test-utils';
import { MyRequestsPage } from './MyRequestsPage';
import { hours, incoming, trade } from '../trades/test-fixtures';

const apiFetch = vi.hoisted(() => vi.fn());
const apiSend = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  apiFetch,
  apiSend,
}));

/** A give-away by the caller (`mem-1`) unless overridden. */
const offer = (id: string, extra: object = {}, assignedTo = 'mem-1') => ({
  id,
  kind: 'GIVE_AWAY',
  status: 'OPEN',
  expiresAt: hours(30),
  version: 3,
  shift: {
    id: 's-' + id,
    startAt: hours(48),
    endAt: hours(53),
    requiredSkillIds: [],
    assignedMembershipId: assignedTo,
    location: 'Kitchen',
    notes: null,
    version: 1,
    openOfferId: id,
  },
  originalOwnerMembershipId: 'mem-1',
  originalOwnerName: 'Me',
  myAcceptanceStatus: null,
  pendingCount: 0,
  ...extra,
});

/** A colleague's give-away the caller asked to take. */
const asked = (id: string, extra: object = {}, assignedTo = 'mem-2') =>
  offer(
    id,
    {
      originalOwnerMembershipId: 'mem-2',
      originalOwnerName: 'Anna',
      myAcceptanceStatus: 'PENDING',
      ...extra,
    },
    assignedTo,
  );

function setup(trades: unknown[], offers: unknown[] = []) {
  apiFetch.mockImplementation((path: string) => {
    if (path.includes('/trades')) return Promise.resolve(trades);
    if (path.includes('/offers')) return Promise.resolve(offers);
    return Promise.reject(new Error('unexpected ' + path));
  });
  apiSend.mockResolvedValue({});
}

const region = (name: string) => screen.findByRole('region', { name });

describe('MyRequestsPage', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiSend.mockReset();
  });

  it('loads my trades and my offers through the existing endpoints', async () => {
    setup([incoming()], [offer('o1')]);
    renderWithOrg(<MyRequestsPage />);
    await region('Needs your answer');
    expect(apiFetch).toHaveBeenCalledWith('/api/v1/orgs/org-1/trades?scope=mine');
    expect(apiFetch).toHaveBeenCalledWith('/api/v1/orgs/org-1/offers?scope=mine');
  });

  it('sorts every kind of request into needs-answer, in-progress and finished', async () => {
    setup(
      [
        incoming(),
        trade({ id: 't3' }),
        trade({ id: 't4', status: 'DECLINED', resolutionReason: 'DECLINED' }),
      ],
      [offer('o1'), asked('o2'), offer('o3', { status: 'EXPIRED' })],
    );
    renderWithOrg(<MyRequestsPage />);
    const needs = await region('Needs your answer');
    expect(within(needs).getByRole('button', { name: 'Accept exchange with Ben' })).toBeVisible();
    expect(within(needs).getByRole('button', { name: 'Decline exchange with Ben' })).toBeVisible();
    expect(within(needs).getByText('Needs your answer', { selector: 'span' })).toBeVisible();
    expect(within(needs).getAllByRole('listitem')).toHaveLength(1);

    const progress = await region('In progress');
    expect(
      within(progress).getByRole('button', { name: 'Withdraw exchange with Ben' }),
    ).toBeVisible();
    expect(within(progress).getByRole('heading', { name: 'Giving a shift away' })).toBeVisible();
    expect(
      within(progress).getByRole('heading', { name: 'Taking a shift from Anna' }),
    ).toBeVisible();
    expect(within(progress).getAllByRole('listitem')).toHaveLength(3);

    const finished = await region('Finished');
    expect(within(finished).getByText('Declined')).toBeVisible();
    expect(within(finished).getByText('Expired')).toBeVisible();
    expect(within(finished).getAllByRole('listitem')).toHaveLength(2);
  });

  it('says who acts next and that a pending exchange has not moved any shift', async () => {
    setup([trade(), trade({ id: 't5', status: 'PENDING_MANAGER_APPROVAL' })]);
    renderWithOrg(<MyRequestsPage />);
    const progress = await region('In progress');
    expect(within(progress).getByText('Awaiting coworker')).toBeVisible();
    expect(within(progress).getByText(/Waiting for Ben to accept or decline/)).toBeVisible();
    expect(within(progress).getByText('Awaiting manager')).toBeVisible();
    expect(within(progress).getByText(/Waiting for a manager to approve/)).toBeVisible();
    expect(within(progress).getAllByText('You are still assigned to your own shift.')).toHaveLength(
      2,
    );
    expect(screen.queryByText(/now work/)).not.toBeInTheDocument();
    expect(screen.queryByText('Completed')).not.toBeInTheDocument();
  });

  it('shows an approved exchange as completed with the new assignment', async () => {
    setup([trade({ status: 'APPROVED' })]);
    renderWithOrg(<MyRequestsPage />);
    const finished = await region('Finished');
    expect(within(finished).getByText('Completed')).toBeVisible();
    expect(within(finished).getByText(/Your schedule has been updated/)).toBeVisible();
    expect(within(finished).getByText('You now work the shift you received.')).toBeVisible();
    expect(within(finished).getByText('You gave')).toBeVisible();
    expect(within(finished).getByText('You got')).toBeVisible();
    expect(within(finished).queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([
    ['DECLINED', 'Declined', /Ben declined this exchange/],
    ['REJECTED', 'Rejected', /manager rejected/],
    ['CANCELLED', 'Cancelled', /was withdrawn/],
    ['EXPIRED', 'Expired', /expired before it was finished/],
    ['INVALIDATED', 'No longer valid', /Nothing was swapped/],
  ] as const)(
    'explains a %s exchange and that nothing was swapped',
    async (status, label, text) => {
      setup([trade({ status })]);
      renderWithOrg(<MyRequestsPage />);
      const finished = await region('Finished');
      expect(within(finished).getByText(label)).toBeVisible();
      expect(within(finished).getByText(text)).toBeVisible();
      expect(within(finished).queryByRole('button')).not.toBeInTheDocument();
    },
  );

  it('offers a recovery link after a declined exchange, never an automatic give-away', async () => {
    setup([trade({ status: 'DECLINED', resolutionReason: 'DECLINED' })]);
    renderWithOrg(<MyRequestsPage />);
    const finished = await region('Finished');
    expect(
      within(finished).getByRole('link', { name: 'Choose another option in My shifts' }),
    ).toHaveAttribute('href', '/orgs/org-1/me/shifts');
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('shows the location of both shifts so the exact proposal is visible', async () => {
    setup([incoming()]);
    renderWithOrg(<MyRequestsPage />);
    const needs = await region('Needs your answer');
    expect(within(needs).getByText('Front')).toBeVisible();
    expect(within(needs).getByText('Bar')).toBeVisible();
    expect(within(needs).getByRole('link', { name: 'Exchange with Ben' })).toHaveAttribute(
      'href',
      '/orgs/org-1/me/trades/t2',
    );
  });

  it('accept and decline send the trade version', async () => {
    setup([incoming({ version: 7 })]);
    renderWithOrg(<MyRequestsPage />);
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

  it('withdrawing an exchange sends the version', async () => {
    setup([trade({ version: 3, status: 'PENDING_MANAGER_APPROVAL' })]);
    renderWithOrg(<MyRequestsPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Withdraw exchange with Ben' }),
    );
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/trades/t1/cancel', {
        version: 3,
      }),
    );
  });

  it('shows an open give-away as still mine and withdraws it with the offer version', async () => {
    setup([], [offer('o1', { pendingCount: 2 })]);
    renderWithOrg(<MyRequestsPage />);
    const progress = await region('In progress');
    expect(within(progress).getByText('Awaiting manager')).toBeVisible();
    expect(within(progress).getByText(/2 colleagues have asked to take it/)).toBeVisible();
    expect(
      within(progress).getByText('You are still assigned to this shift until a manager approves.'),
    ).toBeVisible();
    await userEvent.click(
      within(progress).getByRole('button', { name: /^Withdraw give-away of / }),
    );
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/offers/o1/cancel', {
        version: 3,
      }),
    );
    const message = await screen.findByText('Give-away withdrawn. The shift stays yours.');
    await waitFor(() => expect(message.parentElement).toHaveFocus());
  });

  it('shows an approved give-away as no longer mine, with no action left', async () => {
    setup([], [offer('o1', { status: 'APPROVED' }, 'mem-2')]);
    renderWithOrg(<MyRequestsPage />);
    const finished = await region('Finished');
    expect(within(finished).getByText('Approved')).toBeVisible();
    expect(within(finished).getByText('This shift is no longer yours.')).toBeVisible();
    expect(within(finished).queryByRole('button')).not.toBeInTheDocument();
  });

  it('withdraws my request to take a shift through the acceptance endpoint', async () => {
    setup([], [asked('o2')]);
    renderWithOrg(<MyRequestsPage />);
    const progress = await region('In progress');
    expect(within(progress).getByText('This is not your shift yet.')).toBeVisible();
    await userEvent.click(within(progress).getByRole('button', { name: /^Withdraw request for / }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('DELETE', '/api/v1/orgs/org-1/offers/o2/acceptances/me'),
    );
    expect(await screen.findByText('Request withdrawn.')).toBeVisible();
  });

  it('shows finished requests to take a shift with their outcome', async () => {
    setup(
      [],
      [
        asked('o2', { status: 'APPROVED', myAcceptanceStatus: 'SELECTED' }, 'mem-1'),
        asked('o3', { status: 'APPROVED', myAcceptanceStatus: 'NOT_SELECTED' }),
        asked('o4', {
          kind: 'OPEN_SHIFT',
          status: 'FILLED',
          originalOwnerMembershipId: null,
          originalOwnerName: null,
          myAcceptanceStatus: 'SELECTED',
        }),
      ],
    );
    renderWithOrg(<MyRequestsPage />);
    const finished = await region('Finished');
    expect(within(finished).getByText('This shift is on your schedule.')).toBeVisible();
    expect(within(finished).getByText('A manager chose another colleague.')).toBeVisible();
    expect(within(finished).getByRole('heading', { name: 'Taking an open shift' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'In progress' })).not.toBeInTheDocument();
  });

  it('disables every action while a request is being sent', async () => {
    setup([incoming()], [offer('o1')]);
    apiSend.mockReturnValue(new Promise(() => {}));
    renderWithOrg(<MyRequestsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Accept exchange with Ben' }));
    expect(screen.getByRole('button', { name: 'Accept exchange with Ben' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Decline exchange with Ben' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Withdraw give-away of / })).toBeDisabled();
  });

  it('moves focus to the result after an exchange action succeeds', async () => {
    setup([incoming()]);
    renderWithOrg(<MyRequestsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Decline exchange with Ben' }));
    const message = await screen.findByText('Declined. Nothing was swapped.');
    await waitFor(() => expect(message.parentElement).toHaveFocus());
  });

  it('shows the mapped message and refetches on TRADE_CONFLICT', async () => {
    setup([incoming()]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'TRADE_CONFLICT', message: 'x' } }),
    );
    renderWithOrg(<MyRequestsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Accept exchange with Ben' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed|no longer available/i);
    await waitFor(() => expect(apiFetch.mock.calls.length).toBeGreaterThan(2));
  });

  it('says the exchange was already handled on INVALID_TRANSITION and refetches', async () => {
    setup([incoming()]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'INVALID_TRANSITION', message: 'x' } }),
    );
    renderWithOrg(<MyRequestsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Accept exchange with Ben' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This exchange was already handled. The page has been refreshed.',
    );
    await waitFor(() => expect(apiFetch.mock.calls.length).toBeGreaterThan(2));
  });

  it('explains a give-away that was already closed when withdrawing it', async () => {
    setup([], [offer('o1')]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'INVALID_TRANSITION', message: 'x' } }),
    );
    renderWithOrg(<MyRequestsPage />);
    await userEvent.click(await screen.findByRole('button', { name: /^Withdraw give-away of / }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This offer is no longer open.');
  });

  it('shows a loading state, then an empty state that points to both starting points', async () => {
    setup([]);
    renderWithOrg(<MyRequestsPage />);
    expect(screen.getByText('Loading…')).toBeVisible();
    expect(await screen.findByText('You have no requests.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'My shifts' })).toHaveAttribute(
      'href',
      '/orgs/org-1/me/shifts',
    );
    expect(screen.getByRole('link', { name: 'Find extra shifts' })).toHaveAttribute(
      'href',
      '/orgs/org-1/offers',
    );
  });

  it('shows an error when exchanges cannot be loaded, and still lists the rest', async () => {
    setup([], [offer('o1')]);
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation((p: string) =>
      p.includes('/trades') ? Promise.reject(new Error('x')) : base(p),
    );
    renderWithOrg(<MyRequestsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load your exchanges/i);
    expect(await screen.findByRole('heading', { name: 'Giving a shift away' })).toBeVisible();
    expect(screen.queryByText('You have no requests.')).not.toBeInTheDocument();
  });

  it('shows an error when give-aways cannot be loaded', async () => {
    setup([incoming()]);
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation((p: string) =>
      p.includes('/offers') ? Promise.reject(new Error('x')) : base(p),
    );
    renderWithOrg(<MyRequestsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not load your give-aways and shift requests/i,
    );
  });
});
