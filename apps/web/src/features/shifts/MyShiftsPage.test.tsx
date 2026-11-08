import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithOrg, TEST_ORG } from '../../test-utils';
import { MyShiftsPage } from './MyShiftsPage';
import { incoming, trade, tradeShift } from '../trades/test-fixtures';

const apiFetch = vi.hoisted(() => vi.fn());
const apiSend = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  apiFetch,
  apiSend,
}));

const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

const shift = (id: string, startH: number, extra: object = {}) => ({
  id,
  startAt: hours(startH),
  endAt: hours(startH + 5),
  requiredSkillIds: ['sk1'],
  assignedMembershipId: 'mem-1',
  location: 'Front',
  notes: null,
  version: 1,
  openOfferId: null,
  ...extra,
});

const offerFor = (s: ReturnType<typeof shift>, extra: object = {}) => ({
  id: 'of-' + s.id,
  kind: 'GIVE_AWAY',
  status: 'OPEN',
  expiresAt: hours(30),
  version: 3,
  shift: s,
  originalOwnerMembershipId: 'mem-1',
  originalOwnerName: 'Me',
  myAcceptanceStatus: null,
  pendingCount: 0,
  ...extra,
});

function setup(shifts: unknown[], offers: unknown[] = [], trades: unknown[] = []) {
  apiFetch.mockImplementation((path: string) => {
    if (path.includes('/shifts')) return Promise.resolve(shifts);
    if (path.includes('/offers')) return Promise.resolve(offers);
    if (path.includes('/trades?')) return Promise.resolve(trades);
    if (path.includes('/skills')) return Promise.resolve([{ id: 'sk1', name: 'Barista' }]);
    return Promise.reject(new Error('unexpected ' + path));
  });
  apiSend.mockResolvedValue({});
}

describe('MyShiftsPage', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiSend.mockReset();
  });

  it('requests mine=true with ISO instants and renders skill names and location', async () => {
    setup([shift('s1', 48)]);
    renderWithOrg(<MyShiftsPage />);
    expect(await screen.findByText('Barista')).toBeVisible();
    expect(screen.getByText('Front')).toBeVisible();
    const call = apiFetch.mock.calls.map((c) => c[0] as string).find((p) => p.includes('/shifts'))!;
    expect(call).toMatch(/^\/api\/v1\/orgs\/org-1\/shifts\?/);
    expect(call).toContain('mine=true');
    expect(call).toMatch(/from=\d{4}-\d\d-\d\dT[\d:.]+Z/);
  });

  it('keeps the empty feedback live region from adding space under the header', async () => {
    setup([shift('s1', 48)]);
    renderWithOrg(<MyShiftsPage />);
    await screen.findByText('Barista');
    const region = document.querySelector('[aria-live="polite"][tabindex="-1"]')!;
    expect(region).toBeEmptyDOMElement();
    // Collapses when empty (cancels the gap-4 above it) instead of reserving min-h-6.
    expect(region).toHaveClass('empty:-mt-4');
    expect(region).not.toHaveClass('min-h-6');
  });

  it('offers a shift after confirming in a dialog', async () => {
    setup([shift('s1', 48)]);
    renderWithOrg(<MyShiftsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Offer this shift' }));
    const dialog = await screen.findByRole('dialog');
    expect(apiSend).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/offers', {
        shiftId: 's1',
        kind: 'GIVE_AWAY',
      }),
    );
  });

  it('announces success, names the shift in the dialog and moves focus to feedback', async () => {
    setup([shift('s1', 48)]);
    renderWithOrg(<MyShiftsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Offer this shift' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Front');
    expect(dialog).toHaveTextContent(/\d{2}:\d{2}–\d{2}:\d{2}/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    const note = await screen.findByText('Shift offered.');
    expect(note.parentElement).toHaveAttribute('aria-live', 'polite');
    await waitFor(() => expect(note.parentElement).toHaveFocus());
  });

  it('announces a withdrawn offer', async () => {
    const s = shift('s1', 48, { openOfferId: 'of-s1' });
    setup([s], [offerFor(s)]);
    renderWithOrg(<MyShiftsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Withdraw offer' }));
    expect(await screen.findByText('Offer withdrawn.')).toBeVisible();
  });

  it('uses the org lead time (240 min) to hide the offer button', async () => {
    setup([shift('s1', 3), shift('s2', 5, { location: 'Bar' })]);
    renderWithOrg(<MyShiftsPage />, { ...TEST_ORG, offerLeadTimeMin: 240 });
    await screen.findByText('Bar');
    expect(screen.getAllByRole('button', { name: 'Offer this shift' })).toHaveLength(1);
  });

  it('hides the offer button when an offer is open or start is within 2 hours', async () => {
    const open = shift('s1', 48, { openOfferId: 'of-s1' });
    const soon = shift('s2', 1);
    setup([open, soon], [offerFor(open)]);
    renderWithOrg(<MyShiftsPage />);
    await screen.findAllByText('Barista');
    expect(screen.queryByRole('button', { name: 'Offer this shift' })).toBeNull();
  });

  it('withdraws an own open give-away with the offer version', async () => {
    const s = shift('s1', 48, { openOfferId: 'of-s1' });
    setup([s], [offerFor(s)]);
    renderWithOrg(<MyShiftsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Withdraw offer' }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/offers/of-s1/cancel', {
        version: 3,
      }),
    );
  });

  it('lists my offers with text status badges', async () => {
    const s = shift('s1', 48);
    setup([s], [offerFor(s, { status: 'FILLED' })]);
    renderWithOrg(<MyShiftsPage />);
    const section = await screen.findByRole('region', { name: 'My offers' });
    expect(await within(section).findByText('Filled')).toBeVisible();
  });

  it('shows the interested count only while the offer is open', async () => {
    const a = shift('s1', 48);
    const b = shift('s2', 72);
    setup(
      [a, b],
      [offerFor(a, { pendingCount: 2 }), offerFor(b, { status: 'APPROVED', pendingCount: 0 })],
    );
    renderWithOrg(<MyShiftsPage />);
    const section = await screen.findByRole('region', { name: 'My offers' });
    await within(section).findByText('Approved');
    const [, open, approved] = within(section).getAllByRole('row');
    expect(within(open).getAllByRole('cell').at(-1)).toHaveTextContent('2');
    expect(within(approved).getAllByRole('cell').at(-1)).toHaveTextContent('—');
  });

  it('lists accepted-only offers under My acceptances, not My offers', async () => {
    const s = shift('s1', 48, { assignedMembershipId: 'mem-9' });
    setup(
      [],
      [
        offerFor(s, {
          status: 'FILLED',
          originalOwnerMembershipId: 'mem-9',
          myAcceptanceStatus: 'NOT_SELECTED',
        }),
      ],
    );
    renderWithOrg(<MyShiftsPage />);
    const acceptances = await screen.findByRole('region', { name: 'My acceptances' });
    expect(await within(acceptances).findByText('Not selected')).toBeVisible();
    expect(within(acceptances).getByText('Barista')).toBeVisible();
    expect(
      within(screen.getByRole('table', { name: 'Shifts you have asked to take' })).getAllByRole(
        'row',
      ),
    ).toHaveLength(2);
    const offers = screen.getByRole('region', { name: 'My offers' });
    expect(within(offers).getByText('You have not offered any shifts.')).toBeVisible();
    expect(within(offers).queryByText('Approved')).toBeNull();
    expect(within(offers).queryByText('Filled')).toBeNull();
  });

  it('shows an empty state for My acceptances', async () => {
    setup([]);
    renderWithOrg(<MyShiftsPage />);
    expect(await screen.findByText('You have not asked to take any shifts.')).toBeVisible();
  });

  it('shows errors in an alert region', async () => {
    const { ApiError } = await import('../../lib/api');
    setup([shift('s1', 48)]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'OFFER_ALREADY_OPEN', message: 'x' } }),
    );
    renderWithOrg(<MyShiftsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Offer this shift' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('This shift is already offered.');
  });

  it('explains a 409 TRADE_CONFLICT when offering a shift that is in an exchange', async () => {
    const { ApiError } = await import('../../lib/api');
    setup([shift('s1', 48)]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'TRADE_CONFLICT', message: 'x' } }),
    );
    renderWithOrg(<MyShiftsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Offer this shift' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This shift is in an exchange. Withdraw or finish the exchange first.',
    );
  });

  describe('Exchange', () => {
    it('shows Exchange on a future shift and opens the dialog', async () => {
      setup([shift('s1', 48)]);
      renderWithOrg(<MyShiftsPage />);
      await userEvent.click(await screen.findByRole('button', { name: 'Exchange' }));
      expect(await screen.findByRole('dialog', { name: /exchange/i })).toBeVisible();
    });

    it('hides Exchange for a shift that is in an active trade', async () => {
      const t = trade({
        initiatorShift: tradeShift('s1', 48),
        counterpartyShift: tradeShift('s99', 72),
      });
      setup([shift('s1', 48), shift('s2', 72)], [], [t]);
      renderWithOrg(<MyShiftsPage />);
      await screen.findAllByText('Front');
      await waitFor(() =>
        expect(screen.getAllByRole('button', { name: 'Exchange' })).toHaveLength(1),
      );
    });

    it('hides Exchange for a shift in an active trade where I am the counterparty', async () => {
      const t = incoming({ counterpartyShift: tradeShift('s1', 48) });
      setup([shift('s1', 48)], [], [t]);
      renderWithOrg(<MyShiftsPage />);
      await screen.findByText('Barista');
      await waitFor(() =>
        expect(apiFetch.mock.calls.some((c) => String(c[0]).includes('/trades'))).toBe(true),
      );
      expect(screen.queryByRole('button', { name: 'Exchange' })).not.toBeInTheDocument();
    });

    it('hides Exchange for a shift with an open offer or already started', async () => {
      const s = shift('s1', 48, { openOfferId: 'of-s1' });
      setup([s, shift('s2', -1)], [offerFor(s)]);
      renderWithOrg(<MyShiftsPage />);
      await screen.findAllByText('Front');
      expect(screen.queryByRole('button', { name: 'Exchange' })).not.toBeInTheDocument();
    });

    it('hides Exchange inside the org lead-time window', async () => {
      setup([shift('s1', 3), shift('s2', 5, { location: 'Bar' })]);
      renderWithOrg(<MyShiftsPage />, { ...TEST_ORG, offerLeadTimeMin: 240 });
      await screen.findByText('Bar');
      await waitFor(() =>
        expect(screen.getAllByRole('button', { name: 'Exchange' })).toHaveLength(1),
      );
    });

    it('hides Offer and links "In an exchange" when the shift is held by a trade', async () => {
      const t = incoming({ id: 't7', counterpartyShift: tradeShift('s1', 48) });
      setup([shift('s1', 48)], [], [t]);
      renderWithOrg(<MyShiftsPage />);
      const link = await screen.findByRole('link', { name: 'In an exchange' });
      expect(link).toHaveAttribute('href', '/orgs/org-1/me/trades/t7');
      expect(screen.queryByRole('button', { name: 'Offer this shift' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Exchange' })).not.toBeInTheDocument();
    });

    it('does not offer Exchange or Offer while trades could not be loaded', async () => {
      setup([shift('s1', 48)]);
      const base = apiFetch.getMockImplementation()!;
      apiFetch.mockImplementation((p: string) =>
        p.includes('/trades?') ? Promise.reject(new Error('x')) : base(p),
      );
      renderWithOrg(<MyShiftsPage />);
      await screen.findByText('Barista');
      expect(screen.queryByRole('button', { name: 'Exchange' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /offer/i })).not.toBeInTheDocument();
    });

    it('does not offer Exchange or Offer while trades are still loading', async () => {
      setup([shift('s1', 48)]);
      const base = apiFetch.getMockImplementation()!;
      apiFetch.mockImplementation((p: string) =>
        p.includes('/trades?') ? new Promise(() => {}) : base(p),
      );
      renderWithOrg(<MyShiftsPage />);
      await screen.findByText('Barista');
      expect(screen.queryByRole('button', { name: 'Exchange' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /offer/i })).not.toBeInTheDocument();
    });
  });
});
