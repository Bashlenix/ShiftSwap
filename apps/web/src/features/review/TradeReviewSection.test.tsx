import type { ErrorCode, TradeReviewDto } from '@shiftswap/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { MANAGER_ORG, renderWithOrg } from '../../test-utils';
import { hours, trade, tradeShift } from '../trades/test-fixtures';
import { TradeReviewSection } from './TradeReviewSection';

const apiFetch = vi.hoisted(() => vi.fn());
const apiSend = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  apiFetch,
  apiSend,
}));

const ok = { eligible: true, failedRules: [] };

const review = (extra: Partial<TradeReviewDto> = {}): TradeReviewDto => ({
  ...trade({
    initiatorMembershipId: 'mem-3',
    initiatorName: 'Ana',
    counterpartyMembershipId: 'mem-2',
    counterpartyName: 'Ben',
    status: 'PENDING_MANAGER_APPROVAL',
    counterpartyConsentedAt: hours(-0.5),
  }),
  recheck: { initiator: ok, counterparty: ok, ready: true },
  ...extra,
});

const offer = (id: string, startH: number, extra: object = {}) => ({
  id,
  kind: 'GIVE_AWAY',
  status: 'OPEN',
  expiresAt: hours(startH - 2),
  version: 1,
  shift: {
    ...tradeShift('s-' + id, startH),
    assignedMembershipId: 'mem-4',
    notes: null,
    version: 1,
    openOfferId: id,
  },
  originalOwnerMembershipId: 'mem-4',
  originalOwnerName: 'Cleo',
  myAcceptanceStatus: null,
  pendingCount: 0,
  ...extra,
});

function setup(trades: unknown[], offers: unknown[] = []) {
  apiFetch.mockImplementation((path: string) => {
    if (path.endsWith('/trades?scope=review')) return Promise.resolve(trades);
    if (path.endsWith('/offers?scope=review')) return Promise.resolve(offers);
    return Promise.reject(new Error('unexpected ' + path));
  });
  apiSend.mockResolvedValue({});
}

const render = () => renderWithOrg(<TradeReviewSection />, MANAGER_ORG);
const region = (name: string) => screen.findByRole('region', { name });
const reviewCalls = () =>
  apiFetch.mock.calls.filter(([p]) => p.endsWith('/trades?scope=review')).length;

describe('TradeReviewSection', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiSend.mockReset();
  });

  it('groups trades and soon-starting offers into the four sections', async () => {
    setup(
      [
        review({ id: 'ready' }),
        review({
          id: 'blocked',
          initiatorName: 'Dora',
          counterpartyName: 'Eli',
          recheck: {
            initiator: { eligible: false, failedRules: ['OVERLAP'] },
            counterparty: ok,
            ready: false,
          },
        }),
        review({
          id: 'waiting',
          status: 'PROPOSED',
          initiatorName: 'Finn',
          counterpartyName: 'Gina',
          counterpartyConsentedAt: null,
        }),
      ],
      [offer('soon', 10, { pendingCount: 2 }), offer('later', 100)],
    );
    render();

    const ready = await region('Ready to approve');
    expect(
      await within(ready).findByRole('button', { name: 'Approve exchange between Ana and Ben' }),
    ).toBeEnabled();
    expect(within(ready).queryByText(/Dora/)).toBeNull();

    const blocked = await region('Blocked');
    expect(within(blocked).getByText('Exchange between Dora and Eli')).toBeVisible();
    expect(within(blocked).queryByRole('button', { name: /Approve/ })).toBeNull();
    expect(
      within(blocked).getByRole('button', { name: 'Reject exchange between Dora and Eli' }),
    ).toBeEnabled();

    const waiting = await region('Waiting for employees');
    expect(within(waiting).getByText(/Waiting for Gina to accept or decline/)).toBeVisible();
    expect(within(waiting).queryByRole('button')).toBeNull();

    const uncovered = await region('Starting soon, uncovered');
    const links = within(uncovered).getAllByRole('link', { name: /Open offer for/ });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', '/orgs/org-1/review/soon');
    expect(within(uncovered).getByText('Given away by Cleo')).toBeVisible();
    expect(within(uncovered).getByText('2 people have offered to take it.')).toBeVisible();
  });

  it('shows both people, what each gives, locations, consent and expiry on a ready card', async () => {
    setup([review()]);
    render();
    const ready = await region('Ready to approve');
    expect(await within(ready).findByText('Ana gives, Ben takes')).toBeVisible();
    expect(within(ready).getByText('Ben gives, Ana takes')).toBeVisible();
    expect(within(ready).getByText('Front')).toBeVisible();
    expect(within(ready).getByText('Bar')).toBeVisible();
    expect(within(ready).getByText(/Ana asked on .*Ben agreed on .*Expires /)).toBeVisible();
  });

  it('names the failed rules per person for a blocked trade', async () => {
    setup([
      review({
        recheck: {
          initiator: { eligible: false, failedRules: ['OVERLAP', 'MIN_REST'] },
          counterparty: { eligible: false, failedRules: ['WEEKLY_LIMIT'] },
          ready: false,
        },
      }),
    ]);
    render();
    const blocked = await region('Blocked');
    expect(
      await within(blocked).findByText(
        'Ana: Overlaps another shift, Less than the minimum rest between shifts',
      ),
    ).toBeVisible();
    expect(within(blocked).getByText('Ben: Over the weekly hour limit')).toBeVisible();
    expect(within(blocked).getByText(/Next step: reject it/)).toBeVisible();
  });

  it('approves with one click, sending the version', async () => {
    setup([review({ version: 9 })]);
    render();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Approve exchange between Ana and Ben' }),
    );
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/trades/t1/approve', {
        version: 9,
      }),
    );
    expect(apiSend).toHaveBeenCalledTimes(1);
    const message = await screen.findByText('Approved. Ana and Ben have swapped shifts.');
    await waitFor(() => expect(message.parentElement).toHaveFocus());
  });

  it('rejects with one click, sending only the version', async () => {
    setup([review({ version: 9 })]);
    render();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Reject exchange between Ana and Ben' }),
    );
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/trades/t1/reject', {
        version: 9,
      }),
    );
    expect(apiSend).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText('Rejected the exchange between Ana and Ben. Nothing was swapped.'),
    ).toBeVisible();
  });

  it('disables the decision buttons while a request is pending', async () => {
    setup([review()]);
    apiSend.mockReturnValue(new Promise(() => {}));
    render();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Approve exchange between Ana and Ben' }),
    );
    expect(
      screen.getByRole('button', { name: 'Approve exchange between Ana and Ben' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Reject exchange between Ana and Ben' }),
    ).toBeDisabled();
  });

  it('renders no auto-approve control', async () => {
    setup([review()], [offer('soon', 10)]);
    render();
    await screen.findByRole('button', { name: 'Approve exchange between Ana and Ben' });
    expect(screen.queryByText(/auto/i)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: /all/i })).toBeNull();
  });

  it('names the failed rules per person and refetches when approve answers 422', async () => {
    setup([review()]);
    apiSend.mockRejectedValue(
      new ApiError(422, {
        error: {
          code: 'TRADE_INELIGIBLE',
          message: 'x',
          details: { initiator: [], counterparty: ['UNAVAILABLE'] },
        },
      }),
    );
    render();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Approve exchange between Ana and Ben' }),
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'This exchange no longer works with the scheduling rules. Ben: Marked as unavailable. Nothing was swapped.',
    );
    await waitFor(() => expect(alert.parentElement).toHaveFocus());
    await waitFor(() => expect(reviewCalls()).toBeGreaterThan(1));
  });

  it('says the exchange was already handled on INVALID_TRANSITION and refetches', async () => {
    setup([review()]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'INVALID_TRANSITION', message: 'x' } }),
    );
    render();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Reject exchange between Ana and Ben' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This exchange was already handled. The page has been refreshed.',
    );
    await waitFor(() => expect(reviewCalls()).toBeGreaterThan(1));
  });

  it.each<[number, ErrorCode, string | RegExp]>([
    [409, 'VERSION_CONFLICT', 'This was changed by someone else. The page has been refreshed.'],
    [409, 'TRADE_CONFLICT', /This exchange changed or is no longer available/],
    [409, 'TRADE_EXPIRED', 'This exchange request has expired. Nothing was swapped.'],
    [403, 'SELF_APPROVAL_FORBIDDEN', 'Another manager has to approve an exchange you are part of.'],
  ])('maps %i %s on approve and refetches', async (status, code, copy) => {
    setup([review()]);
    apiSend.mockRejectedValue(new ApiError(status, { error: { code, message: 'x' } }));
    render();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Approve exchange between Ana and Ben' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(copy);
    await waitFor(() => expect(reviewCalls()).toBeGreaterThan(1));
  });

  it('maps TRADE_EXPIRED on reject and refetches', async () => {
    setup([review()]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'TRADE_EXPIRED', message: 'x' } }),
    );
    render();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Reject exchange between Ana and Ben' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This exchange request has expired. Nothing was swapped.',
    );
    await waitFor(() => expect(reviewCalls()).toBeGreaterThan(1));
  });

  it('never offers approval for a trade past its expiry', async () => {
    setup([
      review({ id: 'old', expiresAt: hours(-1) }),
      review({
        id: 'old2',
        status: 'PROPOSED',
        expiresAt: hours(-1),
        counterpartyConsentedAt: null,
      }),
    ]);
    render();
    const expired = await region('Expired, closing soon');
    expect(
      within(expired).getAllByText(/has expired and will be closed automatically/),
    ).toHaveLength(2);
    expect(within(expired).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
    expect(screen.getByText('No exchanges are waiting for your approval.')).toBeVisible();
    expect(screen.getByText('No exchanges are waiting for an employee.')).toBeVisible();
  });

  it('hides the expired section when nothing has expired', async () => {
    setup([review()]);
    render();
    await region('Ready to approve');
    expect(screen.queryByRole('region', { name: 'Expired, closing soon' })).toBeNull();
  });

  it('notes that another manager may need to approve when the viewer is a party', async () => {
    setup([review({ counterpartyMembershipId: 'mem-1', counterpartyName: 'Me' })]);
    render();
    expect(
      await screen.findByText(
        'You are part of this exchange, so another manager may need to approve it.',
      ),
    ).toBeVisible();
  });

  it('shows no party note when the viewer is not part of the exchange', async () => {
    setup([review()]);
    render();
    await screen.findByRole('button', { name: 'Approve exchange between Ana and Ben' });
    expect(screen.queryByText(/You are part of this exchange/)).toBeNull();
  });

  it('shows an empty state in every section', async () => {
    setup([], [offer('later', 100)]);
    render();
    expect(await screen.findByText('No exchanges are waiting for your approval.')).toBeVisible();
    expect(screen.getByText('No exchanges are blocked.')).toBeVisible();
    expect(screen.getByText('No exchanges are waiting for an employee.')).toBeVisible();
    expect(await screen.findByText('No uncovered shifts in the next 48 hours.')).toBeVisible();
  });

  it('shows one error when the exchanges fail to load', async () => {
    apiFetch.mockImplementation((path: string) =>
      path.endsWith('/offers?scope=review') ? Promise.resolve([]) : Promise.reject(new Error('x')),
    );
    render();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load exchanges.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });
});
