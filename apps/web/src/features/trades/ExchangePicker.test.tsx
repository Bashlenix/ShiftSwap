import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ErrorCode } from '@shiftswap/shared';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { errorMessage } from '../../lib/error-messages';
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

const myShift = { ...tradeShift('s1', 48), openToExchange: false };

/** The name carries the shift time, so options from the same person stay distinguishable. */
const CHOOSE_BEN = /^Choose exchange with Ben, .*\d{2}:\d{2}–\d{2}:\d{2}( \(\+1\))?$/;
const SEND = 'Propose exchange';

function open(onDone = vi.fn(), onBack = vi.fn(), shift: typeof myShift = myShift) {
  const onGiveAwayInstead = vi.fn();
  const { container } = renderWithOrg(
    <ExchangePicker
      shift={shift}
      onProposed={onDone}
      onBack={onBack}
      onGiveAwayInstead={onGiveAwayInstead}
    />,
  );
  return { onDone, onBack, onGiveAwayInstead, container };
}

/** `n` options from different shifts of Ben, in the order the server ranked them. */
const many = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    option({ shift: tradeShift(`s${10 + i}`, 96 + i * 24, { location: `Spot ${i + 1}` }) }),
  );

const OPT_IN = "Let colleagues see I'm open to exchanging this shift";
const REFRESH = 'Refresh suggestions';

/**
 * jsdom has no layout, so the 44 px minimum (SDD §33) is checked through the size classes that
 * set it: `h-11`/`h-13` (Button sizes), `size-11` (choose), `min-h-11` (the checkbox's label).
 */
function expectTouchSize(el: HTMLElement) {
  expect(el.className).toMatch(/(^|\s)(h-11|h-13|size-11|min-h-11)(\s|$)/);
}

/** A promise the test resolves or rejects by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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
    expect(dialog).toHaveTextContent('5 hours');
    expect(dialog).toHaveTextContent('Matches your preferred hours');
    expect(dialog).not.toHaveTextContent(/€|pay|wage|tip/i);
  });

  it('never breaks a card time range at its dash (narrow screens wrap after the date)', async () => {
    // Fixed daytime hours (10:00–15:00 Europe/Berlin): a shift relative to "now" crosses
    // midnight when the test runs in the evening, and its label then ends in "(+1)".
    apiFetch.mockResolvedValue([
      option({
        shift: tradeShift('s9', 0, {
          startAt: '2030-06-12T08:00:00.000Z',
          endAt: '2030-06-12T13:00:00.000Z',
          location: 'Terrace',
        }),
      }),
    ]);
    open();
    await screen.findByRole('button', { name: CHOOSE_BEN });
    const range = screen.getByText(/^\d{2}:\d{2}–\d{2}:\d{2}$/);
    expect(range).toHaveClass('whitespace-nowrap');
    expect(range.parentElement).toHaveTextContent(
      /^[A-Za-z]+ \d{1,2} [A-Za-z]+, \d{2}:\d{2}–\d{2}:\d{2}$/,
    );
  });

  it('shows match type, duration and plain-language reasons, and no score or code', async () => {
    apiFetch.mockResolvedValue([option()]);
    const { container } = open();
    await screen.findByRole('button', { name: CHOOSE_BEN });
    expect(screen.getByRole('heading', { name: 'Suggested exchanges' })).toBeVisible();
    expect(screen.getByText('Potential match')).toBeVisible();
    expect(screen.getByText('Matches your preferred hours')).toBeVisible();
    expect(screen.getByText('Both schedules are compatible')).toBeVisible();
    expect(screen.getByText('1 h longer than your shift')).toBeVisible();
    expect(container).not.toHaveTextContent(/POTENTIAL|MUTUAL_INTEREST|SCHEDULES_COMPATIBLE|score/);
  });

  it('labels an opted-in coworker as "Mutually interested match" with the interest reason', async () => {
    apiFetch.mockResolvedValue([
      option({
        matchType: 'MUTUAL_INTEREST',
        reasons: ['COWORKER_INTERESTED', 'SCHEDULES_COMPATIBLE'],
      }),
    ]);
    const { container } = open();
    expect(await screen.findByText('Mutually interested match')).toBeVisible();
    expect(screen.getByText('Coworker has expressed interest in exchanging')).toBeVisible();
    expect(container).not.toHaveTextContent('Potential match');
  });

  it('never calls a potential match willing', async () => {
    apiFetch.mockResolvedValue([option()]);
    const { container } = open();
    await userEvent.click(await screen.findByRole('button', { name: CHOOSE_BEN }));
    expect(container).toHaveTextContent(
      'Ben has not said they want to exchange. They can accept or decline.',
    );
    expect(container).not.toHaveTextContent(/willing|marked this shift/i);
  });

  it('review of a mutual match says the coworker marked the shift open, and still has to accept', async () => {
    apiFetch.mockResolvedValue([
      option({ matchType: 'MUTUAL_INTEREST', reasons: ['COWORKER_INTERESTED'] }),
    ]);
    const { container } = open();
    await userEvent.click(await screen.findByRole('button', { name: CHOOSE_BEN }));
    expect(container).toHaveTextContent(
      'Ben marked this shift as open to exchange. They still have to accept.',
    );
    expect(container).not.toHaveTextContent(/has not said/);
  });

  it('shows 3 suggestions and reveals the rest with "See 2 more"', async () => {
    apiFetch.mockResolvedValue(many(5));
    open();
    await screen.findAllByRole('button', { name: /^Choose exchange with Ben/ });
    expect(screen.getAllByRole('button', { name: /^Choose exchange with Ben/ })).toHaveLength(3);
    await userEvent.click(screen.getByRole('button', { name: 'See 2 more' }));
    const buttons = screen.getAllByRole('button', { name: /^Choose exchange with Ben/ });
    expect(buttons).toHaveLength(5);
    // Focus moves to the first newly shown card, in server order.
    expect(buttons[3]).toHaveFocus();
    expect(screen.queryByRole('button', { name: /^See \d+ more$/ })).not.toBeInTheDocument();
  });

  it('hides "See more" for 3 or fewer', async () => {
    apiFetch.mockResolvedValue(many(3));
    open();
    await screen.findAllByRole('button', { name: /^Choose exchange with Ben/ });
    expect(screen.queryByRole('button', { name: /^See \d+ more$/ })).not.toBeInTheDocument();
  });

  it('review shows both shifts, both durations and the match type before anything is sent', async () => {
    apiFetch.mockResolvedValue([option()]);
    open();
    await userEvent.click(await screen.findByRole('button', { name: CHOOSE_BEN }));
    const review = screen.getByRole('group', { name: 'Review the exchange' });
    expect(within(review).getByText('Potential match')).toBeVisible();
    expect(within(review).getAllByText('5 h scheduled')).toHaveLength(2);
    expect(within(review).getByRole('button', { name: 'Propose exchange' })).toBeVisible();
    expect(apiSend).not.toHaveBeenCalled();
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
    const load = deferred<unknown>();
    apiFetch.mockReturnValue(load.promise);
    open();
    expect(await screen.findByText('Loading…')).toBeVisible();
    await act(async () => load.resolve([]));
    expect(await screen.findByText('No compatible exchanges right now')).toBeVisible();
  });

  it('shows an error state without offering anything', async () => {
    apiFetch.mockRejectedValue(new Error('boom'));
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    expect(screen.queryByRole('button', { name: /choose/i })).not.toBeInTheDocument();
    apiFetch.mockResolvedValue([option()]);
    await userEvent.click(screen.getByRole('button', { name: 'Refresh suggestions' }));
    expect(await screen.findByRole('button', { name: CHOOSE_BEN })).toBeVisible();
  });

  it('shows the API message on a load error', async () => {
    const err = new ApiError(503, { error: { code: 'SERVICE_UNAVAILABLE', message: 'x' } });
    apiFetch.mockRejectedValue(err);
    open();
    expect(errorMessage(err)).toBe('The server is busy. Please try again.');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /^The server is busy\. Please try again\.$/,
    );
    expect(screen.getAllByRole('button', { name: REFRESH })).toHaveLength(1);
  });

  it.each<[ErrorCode, string]>([
    [
      'TRADE_CONFLICT',
      "This shift is already in a give-away or exchange request, so it can't be exchanged right now.",
    ],
    ['TRADE_EXPIRED', 'This shift starts too soon to be exchanged.'],
  ])('words a %s load error as a list problem, with one Refresh', async (code, copy) => {
    apiFetch.mockRejectedValue(new ApiError(409, { error: { code, message: 'x' } }));
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent(copy);
    expect(screen.queryByText(/Nothing was swapped/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: REFRESH })).toHaveLength(1);
  });

  it('does not retry a 4xx load', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(409, { error: { code: 'TRADE_CONFLICT', message: 'x' } }),
    );
    open();
    await screen.findByRole('alert');
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [503, 'SERVICE_UNAVAILABLE'],
    [429, 'RATE_LIMITED'],
  ] as const)('retries a %s load before showing the error', async (status, code) => {
    apiFetch.mockRejectedValue(new ApiError(status, { error: { code, message: 'x' } }));
    open();
    await screen.findByRole('alert');
    expect(apiFetch.mock.calls.length).toBeGreaterThan(1);
  });

  it('shows one Refresh when a stale pick meets an empty list, and none twice on a load error', async () => {
    apiFetch.mockResolvedValueOnce([option()]).mockResolvedValue([]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'TRADE_CONFLICT', message: 'x' } }),
    );
    open();
    await chooseAndSend();
    expect(await screen.findByText('No compatible exchanges right now')).toBeVisible();
    expect(screen.getByText(/This exchange changed or is no longer available/)).toBeVisible();
    expect(screen.getAllByRole('button', { name: REFRESH })).toHaveLength(1);

    // The refetch fails too: the stale-pick error and the load error still share one Refresh.
    apiFetch.mockRejectedValue(new Error('boom'));
    await userEvent.click(screen.getByRole('button', { name: REFRESH }));
    await screen.findByText('Something went wrong. Please try again.');
    expect(
      screen.getAllByRole('button', { name: /^(Refresh suggestions|Refreshing…)$/ }),
    ).toHaveLength(1);
  });

  it('disables Refresh and says so while the options load again', async () => {
    apiFetch.mockResolvedValueOnce([]);
    open();
    const refresh = await screen.findByRole('button', { name: REFRESH });
    const next = deferred<unknown>();
    apiFetch.mockReturnValueOnce(next.promise);
    await userEvent.click(refresh);
    // The empty state stays while the new list loads; its Refresh is busy, not pressable twice.
    const pending = await screen.findByRole('button', { name: 'Refreshing…' });
    expect(pending).toBeDisabled();
    expect(screen.queryByRole('button', { name: REFRESH })).not.toBeInTheDocument();
    await act(async () => next.resolve([option()]));
    expect(await screen.findByRole('button', { name: CHOOSE_BEN })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Refresh/ })).not.toBeInTheDocument();
  });

  it('stale pick: 409 TRADE_CONFLICT returns to the list with the error and a working Refresh', async () => {
    apiFetch.mockResolvedValue([option()]);
    apiSend.mockRejectedValue(
      new ApiError(409, { error: { code: 'TRADE_CONFLICT', message: 'x' } }),
    );
    const { onDone } = open();
    await chooseAndSend();
    const alert = await screen.findByRole('alert');
    expect(alert).toBeVisible();
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: SEND })).not.toBeInTheDocument();
    await waitFor(() => expect(apiFetch.mock.calls.length).toBeGreaterThan(1));
    const before = apiFetch.mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'Refresh suggestions' }));
    await waitFor(() => expect(apiFetch.mock.calls.length).toBeGreaterThan(before));
  });

  it('empty state keeps the shift, offers Refresh and "Give this shift away instead" without sending anything', async () => {
    apiFetch.mockResolvedValue([]);
    const { onGiveAwayInstead, container } = open();
    expect(await screen.findByText('No compatible exchanges right now')).toBeVisible();
    expect(container).toHaveTextContent(
      "No colleague's shift fits the scheduling rules for both of you. Nothing was changed and your shift is still selected.",
    );
    expect(screen.getByRole('button', { name: 'Refresh suggestions' })).toBeVisible();
    expect(screen.getByRole('checkbox', { name: OPT_IN })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Give this shift away instead' }));
    expect(onGiveAwayInstead).toHaveBeenCalledTimes(1);
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('opt-in checkbox reflects the shift and PUTs { open: true }', async () => {
    apiFetch.mockResolvedValue([option()]);
    apiSend.mockResolvedValue({ ...myShift, openToExchange: true });
    open();
    const box = await screen.findByRole('checkbox', { name: OPT_IN });
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription(
      'They see it as a suggestion. Nothing changes until you both agree and a manager approves.',
    );
    await userEvent.click(box);
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        'PUT',
        '/api/v1/orgs/org-1/shifts/s1/exchange-interest',
        { open: true },
      ),
    );
    await waitFor(() => expect(screen.getByRole('checkbox', { name: OPT_IN })).toBeChecked());
  });

  it('opt-in checkbox starts checked for an opted-in shift and PUTs { open: false }', async () => {
    apiFetch.mockResolvedValue([option()]);
    apiSend.mockResolvedValue({ ...myShift, openToExchange: false });
    open(vi.fn(), vi.fn(), { ...myShift, openToExchange: true });
    const box = await screen.findByRole('checkbox', { name: OPT_IN });
    expect(box).toBeChecked();
    await userEvent.click(box);
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        'PUT',
        '/api/v1/orgs/org-1/shifts/s1/exchange-interest',
        { open: false },
      ),
    );
    await waitFor(() => expect(screen.getByRole('checkbox', { name: OPT_IN })).not.toBeChecked());
  });

  it('opt-in checkbox stays on the chosen value while saving; a newer shift prop wins after', async () => {
    apiFetch.mockResolvedValue([option()]);
    const put = deferred<unknown>();
    apiSend.mockReturnValue(put.promise);
    /** The parent's shift data: starts not opted in; the button stands in for a refetch. */
    function Harness() {
      const [serverOpen, setServerOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setServerOpen((v) => !v)}>
            server changes
          </button>
          <ExchangePicker
            shift={{ ...myShift, openToExchange: serverOpen }}
            onProposed={vi.fn()}
            onBack={vi.fn()}
            onGiveAwayInstead={vi.fn()}
          />
        </>
      );
    }
    renderWithOrg(<Harness />);
    const box = await screen.findByRole('checkbox', { name: OPT_IN });
    await userEvent.click(box);
    // Pending: the box shows what was just chosen instead of snapping back.
    expect(screen.getByRole('checkbox', { name: OPT_IN })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: OPT_IN })).toBeDisabled();
    await act(async () => put.resolve({ ...myShift, openToExchange: true }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: OPT_IN })).toBeEnabled());
    // Saved, and the parent's (older) prop still says false: the saved value shows.
    expect(screen.getByRole('checkbox', { name: OPT_IN })).toBeChecked();
    // Newer data arrives through the prop: it wins over the earlier save.
    await userEvent.click(screen.getByRole('button', { name: 'server changes' }));
    expect(screen.getByRole('checkbox', { name: OPT_IN })).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'server changes' }));
    expect(screen.getByRole('checkbox', { name: OPT_IN })).not.toBeChecked();
  });

  it('shows the scheduled hours with the same rounding in the list and the review', async () => {
    const start = Date.now() + 96 * 3_600_000;
    apiFetch.mockResolvedValue([
      option({
        shift: tradeShift('s9', 96, {
          endAt: new Date(start + 7.5 * 3_600_000 + 2 * 60_000).toISOString(),
        }),
      }),
    ]);
    open();
    expect(await screen.findByText('7.5 hours')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: CHOOSE_BEN }));
    const review = screen.getByRole('group', { name: 'Review the exchange' });
    expect(within(review).getByText('7.5 h scheduled')).toBeVisible();
    expect(within(review).getByText('5 h scheduled')).toBeVisible();
  });

  it('shows an opt-in error', async () => {
    apiFetch.mockResolvedValue([option()]);
    apiSend.mockRejectedValue(new Error('boom'));
    open();
    await userEvent.click(await screen.findByRole('checkbox', { name: OPT_IN }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getByRole('checkbox', { name: OPT_IN })).not.toBeChecked();
  });

  // No axe helper exists in this repo and none may be added: assert exact names and the 44 px
  // size classes of every control, so losing either fails here.
  it('names every control in the list and review and keeps each at 44 px', async () => {
    apiFetch.mockResolvedValue(many(4));
    open();
    await screen.findAllByRole('button', { name: /^Choose exchange with Ben/ });
    const list = screen.getByRole('group', { name: 'Exchange options' });
    const names = within(list)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(names).toEqual([
      expect.stringMatching(CHOOSE_BEN),
      expect.stringMatching(CHOOSE_BEN),
      expect.stringMatching(CHOOSE_BEN),
      'See 1 more',
      'Back',
    ]);
    for (const b of within(list).getAllByRole('button')) {
      expect(b).toHaveAccessibleName();
      expectTouchSize(b);
    }
    const box = screen.getByRole('checkbox', { name: OPT_IN });
    expect(box).toHaveAccessibleDescription(/^They see it as a suggestion\./);
    expectTouchSize(box.closest('label')!);

    await userEvent.click(screen.getAllByRole('button', { name: CHOOSE_BEN })[0]!);
    const review = screen.getByRole('group', { name: 'Review the exchange' });
    expect(
      within(review)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Propose exchange', 'Back to options']);
    for (const b of within(review).getAllByRole('button')) expectTouchSize(b);
    expect(review.querySelectorAll('[aria-describedby]').length).toBe(0);
  });

  it('names every control in the empty and error states and keeps each at 44 px', async () => {
    apiFetch.mockResolvedValue([]);
    open();
    await screen.findByText('No compatible exchanges right now');
    const group = screen.getByRole('group', { name: 'Exchange options' });
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([REFRESH, 'Give this shift away instead', 'Back']);
    for (const b of within(group).getAllByRole('button')) expectTouchSize(b);
    expectTouchSize(screen.getByRole('checkbox', { name: OPT_IN }).closest('label')!);
  });

  it('keeps the load-error Refresh named and at 44 px', async () => {
    apiFetch.mockRejectedValue(new Error('boom'));
    open();
    const refresh = await screen.findByRole('button', { name: REFRESH });
    expectTouchSize(refresh);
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
