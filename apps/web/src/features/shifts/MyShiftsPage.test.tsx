import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithOrg, TEST_ORG } from '../../test-utils';
import { MyShiftsPage } from './MyShiftsPage';
import { incoming, option, trade, tradeShift } from '../trades/test-fixtures';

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
  openToExchange: false,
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
    if (path.includes('/trades/options')) return Promise.resolve([option()]);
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
    expect(await screen.findByText('Barista · 5 hours · Front')).toBeVisible();
    const call = apiFetch.mock.calls.map((c) => c[0] as string).find((p) => p.includes('/shifts'))!;
    expect(call).toMatch(/^\/api\/v1\/orgs\/org-1\/shifts\?/);
    expect(call).toContain('mine=true');
    expect(call).toMatch(/from=\d{4}-\d\d-\d\dT[\d:.]+Z/);
  });

  it('keeps the empty feedback live region from adding space under the header', async () => {
    setup([shift('s1', 48)]);
    renderWithOrg(<MyShiftsPage />);
    await screen.findByText('Barista · 5 hours · Front');
    const region = document.querySelector('[aria-live="polite"][tabindex="-1"]')!;
    expect(region).toBeEmptyDOMElement();
    // Collapses when empty (cancels the gap-4 above it) instead of reserving min-h-6.
    expect(region).toHaveClass('empty:-mt-4');
    expect(region).not.toHaveClass('min-h-6');
  });

  const CHANGE = /^Change this shift: /;
  const openChange = async () => {
    await userEvent.click(await screen.findByRole('button', { name: CHANGE }));
    return screen.findByRole('dialog', { name: 'Change this shift' });
  };
  const chooseGiveAway = async () => {
    const dialog = await openChange();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Give away' }));
    return screen.findByRole('dialog', { name: 'Give this shift away' });
  };

  it('lists shifts as cards with one primary action and a way to find extra shifts', async () => {
    setup([shift('s1', 48), shift('s2', 72, { location: 'Bar' })]);
    renderWithOrg(<MyShiftsPage />);
    const list = await screen.findByRole('list', { name: 'Your shifts in the next 14 days' });
    await waitFor(() =>
      expect(within(list).getAllByRole('button', { name: CHANGE })).toHaveLength(2),
    );
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getAllByRole('button')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Find extra shifts' })).toHaveAttribute(
      'href',
      '/orgs/org-1/offers',
    );
    expect(screen.getByRole('link', { name: 'My requests' })).toHaveAttribute(
      'href',
      '/orgs/org-1/me/requests',
    );
  });

  it('"Change this shift" offers exactly an exchange and a give-away, with consequences', async () => {
    setup([shift('s1', 48)]);
    renderWithOrg(<MyShiftsPage />);
    const dialog = await openChange();
    expect(dialog).toHaveTextContent('Front');
    expect(dialog).toHaveTextContent(/\d{2}:\d{2}–\d{2}:\d{2}/);
    expect(dialog).toHaveTextContent('The shift stays yours until a change is approved.');
    expect(within(dialog).getByRole('button', { name: 'Exchange' })).toHaveAccessibleDescription(
      /keep working hours/,
    );
    expect(within(dialog).getByRole('button', { name: 'Give away' })).toHaveAccessibleDescription(
      /fewer hours/,
    );
    expect(apiSend).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('gives a shift away only after an explicit confirmation that explains the consequences', async () => {
    setup([shift('s1', 48)]);
    renderWithOrg(<MyShiftsPage />);
    const dialog = await chooseGiveAway();
    expect(dialog).toHaveTextContent('The shift stays yours until then.');
    expect(dialog).toHaveTextContent('It is not guaranteed that someone takes it.');
    expect(dialog).toHaveTextContent('Once approved, you have fewer scheduled hours.');
    expect(apiSend).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Give shift away' }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/offers', {
        shiftId: 's1',
        kind: 'GIVE_AWAY',
      }),
    );
    expect(apiSend).toHaveBeenCalledTimes(1);
  });

  it('can go back from the give-away step without sending anything', async () => {
    setup([shift('s1', 48)]);
    renderWithOrg(<MyShiftsPage />);
    const dialog = await chooseGiveAway();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Back' }));
    const first = await screen.findByRole('dialog', { name: 'Change this shift' });
    await waitFor(() =>
      expect(within(first).getByRole('heading', { name: 'Change this shift' })).toHaveFocus(),
    );
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('announces the give-away, says the shift stays mine and moves focus to feedback', async () => {
    setup([shift('s1', 48)]);
    renderWithOrg(<MyShiftsPage />);
    const dialog = await chooseGiveAway();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Give shift away' }));
    const note = await screen.findByText(
      'Shift offered to your colleagues. It stays yours until a manager approves someone.',
    );
    expect(note.parentElement).toHaveAttribute('aria-live', 'polite');
    await waitFor(() => expect(note.parentElement).toHaveFocus());
  });

  it('shows the exchange result even after an earlier give-away error', async () => {
    const { ApiError } = await import('../../lib/api');
    setup([shift('s1', 48)]);
    apiSend.mockRejectedValueOnce(
      new ApiError(409, { error: { code: 'OFFER_ALREADY_OPEN', message: 'x' } }),
    );
    renderWithOrg(<MyShiftsPage />);
    const giveAway = await chooseGiveAway();
    await userEvent.click(within(giveAway).getByRole('button', { name: 'Give shift away' }));
    await screen.findByRole('alert');
    const first = await openChange();
    await userEvent.click(within(first).getByRole('button', { name: 'Exchange' }));
    await userEvent.click(
      await screen.findByRole('button', { name: /^Choose exchange with Ben, / }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Propose exchange' }));
    expect(await screen.findByText(/^Exchange request sent to Ben\./)).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('exchanges through the existing trade endpoint after a review step', async () => {
    setup([shift('s1', 48)]);
    renderWithOrg(<MyShiftsPage />);
    const first = await openChange();
    await userEvent.click(within(first).getByRole('button', { name: 'Exchange' }));
    const dialog = await screen.findByRole('dialog', { name: 'Exchange this shift' });
    expect(dialog).toHaveTextContent(/colleague must accept/i);
    expect(dialog).toHaveTextContent(/manager must approve/i);
    expect(apiFetch).toHaveBeenCalledWith('/api/v1/orgs/org-1/trades/options?shiftId=s1');
    await userEvent.click(
      await within(dialog).findByRole('button', { name: /^Choose exchange with Ben, / }),
    );
    expect(apiSend).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Propose exchange' }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/trades', {
        myShiftId: 's1',
        theirShiftId: 's9',
      }),
    );
    const note = await screen.findByText(/^Exchange request sent to Ben\./);
    expect(note).toHaveTextContent('Your shift does not change until then.');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('never turns an exchange without options into a give-away', async () => {
    setup([shift('s1', 48)]);
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation((p: string) =>
      p.includes('/trades/options') ? Promise.resolve([]) : base(p),
    );
    renderWithOrg(<MyShiftsPage />);
    const first = await openChange();
    await userEvent.click(within(first).getByRole('button', { name: 'Exchange' }));
    expect(await screen.findByText('No compatible exchanges right now')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('dialog', { name: 'Change this shift' })).toBeVisible();
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('"Give this shift away instead" from the empty exchange state only opens the explanation', async () => {
    setup([shift('s1', 48)]);
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation((p: string) =>
      p.includes('/trades/options') ? Promise.resolve([]) : base(p),
    );
    renderWithOrg(<MyShiftsPage />);
    const first = await openChange();
    await userEvent.click(within(first).getByRole('button', { name: 'Exchange' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Give this shift away instead' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Give this shift away' });
    expect(dialog).toHaveTextContent('It is not guaranteed that someone takes it.');
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('keeps the saved "open to exchange" choice after Back and Exchange again', async () => {
    let opted = false;
    setup([]);
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation((p: string) =>
      p.includes('/shifts')
        ? Promise.resolve([shift('s1', 48, { openToExchange: opted })])
        : base(p),
    );
    apiSend.mockImplementation((method: string, path: string, body: { open: boolean }) => {
      if (method === 'PUT' && path.endsWith('/exchange-interest')) {
        opted = body.open;
        return Promise.resolve(shift('s1', 48, { openToExchange: opted }));
      }
      return Promise.reject(new Error('unexpected ' + path));
    });
    renderWithOrg(<MyShiftsPage />);
    const dialog = await openChange();
    const LABEL = /open to exchanging this shift/;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Exchange' }));
    const box = await within(dialog).findByRole('checkbox', { name: LABEL });
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    await waitFor(() => expect(opted).toBe(true));
    await waitFor(() =>
      expect(within(dialog).getByRole('checkbox', { name: LABEL })).toBeEnabled(),
    );

    await userEvent.click(within(dialog).getByRole('button', { name: 'Back' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Exchange' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('checkbox', { name: LABEL })).toBeChecked(),
    );
  });

  it('shows an offered shift as still mine and withdraws it with the offer version', async () => {
    const s = shift('s1', 48, { openOfferId: 'of-s1' });
    setup([s], [offerFor(s, { pendingCount: 2 })]);
    renderWithOrg(<MyShiftsPage />);
    expect(await screen.findByText('Offered to colleagues')).toBeVisible();
    expect(
      await screen.findByText(
        '2 colleagues want it. Still your shift until a manager approves. To choose something else, withdraw the offer first.',
      ),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: /^Withdraw offer: / }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/offers/of-s1/cancel', {
        version: 3,
      }),
    );
    expect(await screen.findByText('Offer withdrawn. The shift stays yours.')).toBeVisible();
  });

  it('does not allow a second request on a shift that is already offered', async () => {
    const s = shift('s1', 48, { openOfferId: 'of-s1' });
    setup([s], [offerFor(s)]);
    renderWithOrg(<MyShiftsPage />);
    await screen.findByRole('button', { name: /^Withdraw offer: / });
    expect(screen.queryByRole('button', { name: CHANGE })).not.toBeInTheDocument();
  });

  it('uses the org lead time (240 min) to stop late changes and says why', async () => {
    setup([shift('s1', 3), shift('s2', 5, { location: 'Bar' })]);
    renderWithOrg(<MyShiftsPage />, { ...TEST_ORG, offerLeadTimeMin: 240 });
    await waitFor(() => expect(screen.getAllByRole('button', { name: CHANGE })).toHaveLength(1));
    expect(screen.getByText('Starts too soon to be changed.')).toBeVisible();
  });

  it('does not offer a change for a shift that already started', async () => {
    setup([shift('s2', -1)]);
    renderWithOrg(<MyShiftsPage />);
    expect(await screen.findByText('Starts too soon to be changed.')).toBeVisible();
    expect(screen.queryByRole('button', { name: CHANGE })).not.toBeInTheDocument();
  });

  it('shows give-away errors in an alert region', async () => {
    const { ApiError } = await import('../../lib/api');
    setup([shift('s1', 48)]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'OFFER_ALREADY_OPEN', message: 'x' } }),
    );
    renderWithOrg(<MyShiftsPage />);
    const dialog = await chooseGiveAway();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Give shift away' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This shift is already offered to your colleagues.',
    );
  });

  it('explains a 409 TRADE_CONFLICT when giving away a shift that is in an exchange', async () => {
    const { ApiError } = await import('../../lib/api');
    setup([shift('s1', 48)]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'TRADE_CONFLICT', message: 'x' } }),
    );
    renderWithOrg(<MyShiftsPage />);
    const dialog = await chooseGiveAway();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Give shift away' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This shift is in an exchange request. Withdraw or finish that request first.',
    );
  });

  it('shows loading, error and empty states', async () => {
    setup([]);
    renderWithOrg(<MyShiftsPage />);
    expect(screen.getByText('Loading…')).toBeVisible();
    expect(await screen.findByText('You have no shifts in the next 14 days.')).toBeVisible();
  });

  it('says so when the shifts cannot be loaded', async () => {
    setup([]);
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation((p: string) =>
      p.includes('/shifts') ? Promise.reject(new Error('x')) : base(p),
    );
    renderWithOrg(<MyShiftsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your shifts.');
  });

  describe('shifts in an exchange', () => {
    it('shows a pending exchange as still my shift and links to the request', async () => {
      const t = incoming({ id: 't7', counterpartyShift: tradeShift('s1', 48) });
      setup([shift('s1', 48)], [], [t]);
      renderWithOrg(<MyShiftsPage />);
      const link = await screen.findByRole('link', { name: 'View exchange request' });
      expect(link).toHaveAttribute('href', '/orgs/org-1/me/trades/t7');
      expect(screen.getByText('In an exchange request')).toBeVisible();
      // A colleague proposed to me: I cannot withdraw, only decline.
      expect(
        screen.getByText(
          'Still your shift until a manager approves the exchange. To choose something else, decline the request first.',
        ),
      ).toBeVisible();
      expect(screen.queryByRole('button', { name: CHANGE })).not.toBeInTheDocument();
    });

    it('tells the initiator to withdraw the request', async () => {
      const t = trade({ initiatorShift: tradeShift('s1', 48) });
      setup([shift('s1', 48)], [], [t]);
      renderWithOrg(<MyShiftsPage />);
      expect(
        await screen.findByText(
          'Still your shift until a manager approves the exchange. To choose something else, withdraw the request first.',
        ),
      ).toBeVisible();
    });

    it('tells a counterparty who already agreed to withdraw their agreement', async () => {
      const t = incoming({
        status: 'PENDING_MANAGER_APPROVAL',
        counterpartyConsentedAt: hours(-1),
        counterpartyShift: tradeShift('s1', 48),
      });
      setup([shift('s1', 48)], [], [t]);
      renderWithOrg(<MyShiftsPage />);
      expect(
        await screen.findByText(
          'Still your shift until a manager approves the exchange. To choose something else, withdraw your agreement first.',
        ),
      ).toBeVisible();
    });

    it('keeps a shift I proposed to exchange locked while another stays changeable', async () => {
      const t = trade({
        initiatorShift: tradeShift('s1', 48),
        counterpartyShift: tradeShift('s99', 72),
      });
      setup([shift('s1', 48), shift('s2', 72)], [], [t]);
      renderWithOrg(<MyShiftsPage />);
      await waitFor(() => expect(screen.getAllByRole('button', { name: CHANGE })).toHaveLength(1));
      expect(screen.getAllByRole('link', { name: 'View exchange request' })).toHaveLength(1);
    });

    it('treats a finished exchange as no hold on the shift', async () => {
      const t = trade({ status: 'DECLINED', initiatorShift: tradeShift('s1', 48) });
      setup([shift('s1', 48)], [], [t]);
      renderWithOrg(<MyShiftsPage />);
      expect(await screen.findByRole('button', { name: CHANGE })).toBeVisible();
      expect(screen.queryByText('In an exchange request')).not.toBeInTheDocument();
    });

    it('points to My requests when a colleague waits for my answer', async () => {
      setup([shift('s1', 48)], [], [incoming()]);
      renderWithOrg(<MyShiftsPage />);
      expect(
        await screen.findByText(/A colleague asked to exchange shifts with you\./),
      ).toBeVisible();
      expect(screen.getByRole('link', { name: 'Answer in My requests' })).toHaveAttribute(
        'href',
        '/orgs/org-1/me/requests',
      );
    });

    it('does not offer a change while trades could not be loaded, and says why', async () => {
      setup([shift('s1', 48)]);
      const base = apiFetch.getMockImplementation()!;
      apiFetch.mockImplementation((p: string) =>
        p.includes('/trades?') ? Promise.reject(new Error('x')) : base(p),
      );
      renderWithOrg(<MyShiftsPage />);
      await screen.findByText(/Barista/);
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /shifts cannot be changed right now/,
      );
      expect(screen.queryByRole('button', { name: CHANGE })).not.toBeInTheDocument();
    });

    it('does not offer a change while trades are still loading', async () => {
      setup([shift('s1', 48)]);
      const base = apiFetch.getMockImplementation()!;
      apiFetch.mockImplementation((p: string) =>
        p.includes('/trades?') ? new Promise(() => {}) : base(p),
      );
      renderWithOrg(<MyShiftsPage />);
      await screen.findByText(/Barista/);
      expect(screen.queryByRole('button', { name: CHANGE })).not.toBeInTheDocument();
    });
  });
});
