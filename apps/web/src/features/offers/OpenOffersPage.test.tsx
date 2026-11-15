import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { renderWithOrg } from '../../test-utils';
import { OpenOffersPage } from './OpenOffersPage';

const apiFetch = vi.hoisted(() => vi.fn());
const apiSend = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  apiFetch,
  apiSend,
}));

const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

const offer = (id: string, extra: object = {}) => ({
  id,
  kind: 'GIVE_AWAY',
  status: 'OPEN',
  expiresAt: hours(30),
  version: 1,
  shift: {
    id: 's-' + id,
    startAt: hours(48),
    endAt: hours(53),
    requiredSkillIds: ['sk1'],
    assignedMembershipId: 'other',
    location: 'Terrace',
    notes: null,
    version: 1,
    openOfferId: id,
  },
  originalOwnerMembershipId: 'other',
  originalOwnerName: 'Anna Schmidt',
  myAcceptanceStatus: null,
  pendingCount: 0,
  ...extra,
});

function setup(offers: unknown[]) {
  apiFetch.mockImplementation((path: string) => {
    if (path.includes('/offers')) return Promise.resolve(offers);
    if (path.includes('/skills')) return Promise.resolve([{ id: 'sk1', name: 'Barista' }]);
    return Promise.reject(new Error('unexpected ' + path));
  });
  apiSend.mockResolvedValue({});
}

describe('OpenOffersPage', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiSend.mockReset();
  });

  const renderAt = (route: string) =>
    renderWithOrg(
      <Routes>
        <Route path="/orgs/:orgId/offers" element={<OpenOffersPage />} />
        <Route path="/orgs/:orgId/offers/:offerId" element={<OpenOffersPage />} />
      </Routes>,
      undefined,
      route,
    );

  const ASK = /^Ask for this shift: /;
  const TAKE = /^Take this shift: /;
  const cards = () =>
    within(screen.getByRole('list', { name: 'Extra shifts you can take' })).getAllByRole(
      'listitem',
    );

  it('is titled Find extra shifts and explains each kind of shift in plain words', async () => {
    setup([offer('o1'), offer('o2', { kind: 'OPEN_SHIFT', originalOwnerName: null })]);
    renderWithOrg(<OpenOffersPage />);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Find extra shifts' }),
    ).toBeVisible();
    await screen.findByRole('button', { name: ASK });
    const [giveAway, open] = cards();
    expect(giveAway).toHaveTextContent(
      'Anna Schmidt is giving this shift away. A manager decides who gets it.',
    );
    expect(open).toHaveTextContent('Open shift. It is yours as soon as you take it.');
    expect(open).not.toHaveTextContent('Anna Schmidt');
    expect(within(open).getByRole('button', { name: TAKE })).toBeVisible();
    expect(within(open).queryByRole('button', { name: ASK })).toBeNull();
  });

  it('a link to one offer shows only that offer, with a way back to all', async () => {
    setup([offer('o1'), offer('o2', { originalOwnerName: 'Ben' })]);
    renderAt('/orgs/org-1/offers/o2');
    expect(await screen.findByText(/^Ben is giving this shift away/)).toBeVisible();
    expect(cards()).toHaveLength(1);
    await userEvent.click(screen.getByRole('link', { name: 'Show all extra shifts' }));
    expect(await screen.findByText(/^Anna Schmidt is giving this shift away/)).toBeVisible();
    expect(cards()).toHaveLength(2);
  });

  it('a link to an offer that is gone says so', async () => {
    setup([offer('o1')]);
    renderAt('/orgs/org-1/offers/gone');
    expect(await screen.findByText('This shift is no longer available to you.')).toBeVisible();
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.getByRole('link', { name: 'Show all extra shifts' })).toHaveAttribute(
      'href',
      '/orgs/org-1/offers',
    );
  });

  it('loads scope=eligible, shows skills and the policy note, and has no detail links', async () => {
    setup([offer('o1')]);
    renderWithOrg(<OpenOffersPage />);
    expect(await screen.findByText('Barista · 5 hours · Terrace')).toBeVisible();
    expect(apiFetch).toHaveBeenCalledWith('/api/v1/orgs/org-1/offers?scope=eligible');
    expect(screen.getByText(/company policy, not legal compliance/)).toBeVisible();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('asks for a give-away through the acceptance endpoint and says it is not mine yet', async () => {
    setup([offer('o1')]);
    renderWithOrg(<OpenOffersPage />);
    await userEvent.click(await screen.findByRole('button', { name: ASK }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/offers/o1/acceptances'),
    );
    const note = await screen.findByText(
      'Request sent. A manager decides who gets the shift; it is not yours yet.',
    );
    await waitFor(() => expect(note.parentElement).toHaveFocus());
  });

  it('withdraws an existing request', async () => {
    setup([offer('o1', { myAcceptanceStatus: 'PENDING' })]);
    renderWithOrg(<OpenOffersPage />);
    expect(await screen.findByText('Awaiting manager')).toBeVisible();
    expect(screen.queryByRole('button', { name: ASK })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Withdraw request: / }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('DELETE', '/api/v1/orgs/org-1/offers/o1/acceptances/me'),
    );
    expect(await screen.findByText('Request withdrawn.')).toBeVisible();
  });

  it('shows an approved request as text with no button', async () => {
    setup([offer('o1', { myAcceptanceStatus: 'SELECTED' })]);
    renderWithOrg(<OpenOffersPage />);
    expect(await screen.findByText('Approved')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('lets an invalidated request be sent again, with an explanation', async () => {
    setup([offer('o1', { myAcceptanceStatus: 'INVALIDATED' })]);
    renderWithOrg(<OpenOffersPage />);
    expect(
      await screen.findByText(/The shift changed, so your earlier request was closed\./),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: ASK }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/offers/o1/acceptances'),
    );
  });

  it('takes an open shift through the claim endpoint', async () => {
    setup([offer('o2', { kind: 'OPEN_SHIFT', originalOwnerMembershipId: null })]);
    renderWithOrg(<OpenOffersPage />);
    await userEvent.click(await screen.findByRole('button', { name: TAKE }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/offers/o2/claim'),
    );
    expect(await screen.findByText('Shift taken. It is now on your schedule.')).toBeVisible();
  });

  it('disables the buttons while a request is being sent', async () => {
    setup([offer('o1'), offer('o2', { kind: 'OPEN_SHIFT' })]);
    apiSend.mockReturnValue(new Promise(() => {}));
    renderWithOrg(<OpenOffersPage />);
    await userEvent.click(await screen.findByRole('button', { name: TAKE }));
    expect(screen.getByRole('button', { name: TAKE })).toBeDisabled();
    expect(screen.getByRole('button', { name: ASK })).toBeDisabled();
  });

  it('explains in plain sentences why a shift cannot be taken (422)', async () => {
    setup([offer('o1')]);
    apiSend.mockRejectedValue(
      new ApiError(422, {
        error: {
          code: 'INELIGIBLE',
          message: 'x',
          details: { failedRules: ['OVERLAP', 'MIN_REST'] },
        },
      }),
    );
    renderWithOrg(<OpenOffersPage />);
    await userEvent.click(await screen.findByRole('button', { name: ASK }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      "You can't take this shift. You already have a shift at that time. It would leave too little rest between your shifts.",
    );
    expect(alert).not.toHaveTextContent(/OVERLAP|MIN_REST/);
  });

  it('handles a shift someone else took first (409) and refreshes the list', async () => {
    setup([offer('o2', { kind: 'OPEN_SHIFT' })]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'OFFER_ALREADY_FILLED', message: 'x' } }),
    );
    renderWithOrg(<OpenOffersPage />);
    await userEvent.click(await screen.findByRole('button', { name: TAKE }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Someone else claimed this shift first.',
    );
    await waitFor(() =>
      expect(
        apiFetch.mock.calls.filter(([p]) => String(p).includes('/offers')).length,
      ).toBeGreaterThan(1),
    );
  });

  it('shows loading, then an empty state', async () => {
    setup([]);
    renderWithOrg(<OpenOffersPage />);
    expect(screen.getByText('Loading…')).toBeVisible();
    expect(await screen.findByText('No extra shifts right now.')).toBeVisible();
  });

  it('shows an error when the shifts cannot be loaded', async () => {
    apiFetch.mockRejectedValue(new Error('x'));
    renderWithOrg(<OpenOffersPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load extra shifts.');
  });
});
