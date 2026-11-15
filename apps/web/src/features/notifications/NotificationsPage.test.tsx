import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { notificationPath, type NotificationDto } from '@shiftswap/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MANAGER_ORG, renderWithOrg } from '../../test-utils';
import { NotificationsPage } from './NotificationsPage';
import { useUnreadCount } from './useUnreadCount';

const apiFetch = vi.hoisted(() => vi.fn());
const apiSend = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  apiFetch,
  apiSend,
}));

const item = (id: string, over: Partial<NotificationDto> = {}): NotificationDto => ({
  id,
  type: 'OFFER_CREATED',
  names: {},
  readAt: null,
  createdAt: '2026-10-20T10:00:00Z',
  payload: {
    offerId: 'of1',
    shiftStartAt: '2026-10-24T08:00:00Z',
    shiftEndAt: '2026-10-24T16:00:00Z',
    role: 'eligible',
  },
  ...over,
});

function Badge() {
  return <span data-testid="badge">{useUnreadCount('org-1')}</span>;
}

describe('NotificationsPage', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiSend.mockReset();
  });

  it('lists notifications with New markers on unread ones and links', async () => {
    apiFetch.mockResolvedValue({
      items: [
        item('a'),
        item('b', {
          type: 'OFFER_APPROVED',
          readAt: '2026-10-21T10:00:00Z',
          payload: { ...item('x').payload, role: 'selected' },
        }),
      ],
      nextCursor: null,
    });
    renderWithOrg(<NotificationsPage />, MANAGER_ORG);
    const first = (
      await screen.findByText('New shift available: Sat 24 Oct, 10:00–18:00.')
    ).closest('li')!;
    expect(within(first).getByText('New')).toBeVisible();
    expect(within(first).getByRole('link', { name: 'View shift' })).toHaveAttribute(
      'href',
      '/orgs/org-1/offers/of1',
    );
    const second = screen.getByText('You got the shift Sat 24 Oct, 10:00–18:00.').closest('li')!;
    expect(within(second).queryByText('New')).toBeNull();
    expect(within(second).getByRole('link', { name: 'My shifts' })).toBeVisible();
  });

  it('links every notification to the same path as its email (shared notificationPath)', async () => {
    const base = item('x').payload;
    const items = [
      item('c', { payload: { ...base, role: 'manager' } }),
      item('d', { type: 'OFFER_EXPIRED', payload: { ...base, role: 'owner' } }),
      item('e', { type: 'OFFER_APPROVED', payload: { ...base, role: 'notSelected' } }),
      item('f', { type: 'ACCEPTANCE_INVALIDATED', payload: { ...base, role: 'candidate' } }),
      item('g', { type: 'OPEN_SHIFT_FILLED', payload: { ...base, role: 'manager' } }),
    ];
    apiFetch.mockResolvedValue({ items, nextCursor: null });
    renderWithOrg(<NotificationsPage />, MANAGER_ORG);
    await screen.findAllByRole('listitem');
    const lis = screen.getAllByRole('listitem');
    expect(lis).toHaveLength(items.length);
    items.forEach((n, i) => {
      expect(within(lis[i]).getByRole('link')).toHaveAttribute(
        'href',
        notificationPath('org-1', n),
      );
    });
    expect(within(lis[0]).getByRole('link')).toHaveAccessibleName('Offer review');
    expect(within(lis[1]).getByRole('link')).toHaveAccessibleName('My requests');
    expect(within(lis[2]).getByRole('link')).toHaveAccessibleName('My requests');
    expect(within(lis[3]).getByRole('link')).toHaveAccessibleName('View shift');
  });

  it('links a request that went to someone else to My requests, where its outcome shows', async () => {
    apiFetch.mockResolvedValue({
      items: [
        item('n', {
          type: 'OFFER_APPROVED',
          payload: { ...item('x').payload, role: 'notSelected' },
        }),
      ],
      nextCursor: null,
    });
    renderWithOrg(<NotificationsPage />);
    const [li] = await screen.findAllByRole('listitem');
    expect(within(li).getByRole('link', { name: 'My requests' })).toHaveAttribute(
      'href',
      '/orgs/org-1/me/requests',
    );
  });

  it('links a trade notification to that exchange', async () => {
    const n = item('t', {
      type: 'TRADE_PROPOSED',
      payload: {
        tradeId: 'tr1',
        shiftStartAt: '2026-10-24T08:00:00Z',
        shiftEndAt: '2026-10-24T16:00:00Z',
        incomingShiftStartAt: '2026-10-25T08:00:00Z',
        incomingShiftEndAt: '2026-10-25T16:00:00Z',
        role: 'counterparty',
      },
    });
    apiFetch.mockResolvedValue({ items: [n], nextCursor: null });
    renderWithOrg(<NotificationsPage />);
    const [li] = await screen.findAllByRole('listitem');
    expect(within(li).getByRole('link', { name: 'View exchange request' })).toHaveAttribute(
      'href',
      '/orgs/org-1/me/trades/tr1',
    );
  });

  it('shows no link when the target is the notifications page itself', async () => {
    apiFetch.mockResolvedValue({
      items: [item('h', { type: 'MEMBER_DEACTIVATED', payload: {} })],
      nextCursor: null,
    });
    renderWithOrg(<NotificationsPage />, MANAGER_ORG);
    const li = (await screen.findByText(/A member was deactivated/)).closest('li')!;
    expect(within(li).queryByRole('link')).toBeNull();
  });

  it('shows an empty state', async () => {
    apiFetch.mockResolvedValue({ items: [], nextCursor: null });
    renderWithOrg(<NotificationsPage />);
    expect(await screen.findByText('No notifications yet.')).toBeVisible();
  });

  it('marks all as read and refetches', async () => {
    apiFetch.mockResolvedValue({ items: [item('a')], nextCursor: null });
    apiSend.mockResolvedValue(undefined);
    renderWithOrg(<NotificationsPage />);
    await screen.findByText(/New shift available/);
    const calls = apiFetch.mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
    expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/notifications/read');
    await waitFor(() => expect(apiFetch.mock.calls.length).toBeGreaterThan(calls));
    expect(await screen.findByText('All notifications marked as read.')).toBeVisible();
  });

  describe('mark a single notification as read', () => {
    const TEXT = 'New shift available: Sat 24 Oct, 10:00–18:00.';

    it('shows the button on unread items only', async () => {
      apiFetch.mockResolvedValue({
        items: [item('a'), item('b', { readAt: '2026-10-21T10:00:00Z' })],
        nextCursor: null,
      });
      renderWithOrg(<NotificationsPage />);
      await screen.findAllByRole('listitem');
      const [unread, read] = screen.getAllByRole('listitem');
      expect(within(unread).getByRole('button', { name: `Mark as read: ${TEXT}` })).toBeVisible();
      expect(within(read).queryByRole('button')).toBeNull();
    });

    it('sends exactly the id, marks the item read and drops the badge by one', async () => {
      let count = 2;
      let readIds: string[] = [];
      apiFetch.mockImplementation((path: string) =>
        Promise.resolve(
          path.endsWith('/unread-count')
            ? { count }
            : {
                items: [
                  item('a', { readAt: readIds.includes('a') ? '2026-10-21T10:00:00Z' : null }),
                  item('b'),
                ],
                nextCursor: null,
              },
        ),
      );
      apiSend.mockImplementation(() => {
        readIds = ['a'];
        count = 1;
        return Promise.resolve(undefined);
      });
      renderWithOrg(
        <>
          <Badge />
          <NotificationsPage />
        </>,
      );
      await waitFor(() => expect(screen.getByTestId('badge')).toHaveTextContent('2'));
      const [first] = await screen.findAllByRole('listitem');
      await userEvent.click(within(first).getByRole('button', { name: /^Mark as read:/ }));
      expect(apiSend).toHaveBeenCalledTimes(1);
      expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/orgs/org-1/notifications/read', {
        ids: ['a'],
      });
      await waitFor(() => expect(screen.getByTestId('badge')).toHaveTextContent('1'));
      const [firstAfter, second] = screen.getAllByRole('listitem');
      expect(within(firstAfter).queryByRole('button')).toBeNull();
      expect(within(firstAfter).queryByText('New')).toBeNull();
      expect(within(second).getByRole('button', { name: /^Mark as read:/ })).toBeVisible();
      expect(screen.getByText('Marked as read.')).toBeVisible();
    });

    it('moves focus to the item, never body, after Mark as read removes the button', async () => {
      apiFetch.mockResolvedValue({ items: [item('a'), item('b')], nextCursor: null });
      apiSend.mockResolvedValue(undefined);
      renderWithOrg(<NotificationsPage />);
      const [first] = await screen.findAllByRole('listitem');
      await userEvent.click(within(first).getByRole('button', { name: /^Mark as read:/ }));
      await waitFor(() => expect(within(first).queryByRole('button')).toBeNull());
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(first);
    });

    it('announces every Mark as read, not just the first (fresh status node each time)', async () => {
      apiFetch.mockResolvedValue({ items: [item('a'), item('b')], nextCursor: null });
      apiSend.mockResolvedValue(undefined);
      renderWithOrg(<NotificationsPage />);
      const [first, second] = await screen.findAllByRole('listitem');
      await userEvent.click(within(first).getByRole('button', { name: /^Mark as read:/ }));
      const firstNotice = screen.getByText('Marked as read.');
      await userEvent.click(within(second).getByRole('button', { name: /^Mark as read:/ }));
      const secondNotice = screen.getByText('Marked as read.');
      expect(secondNotice).not.toBe(firstNotice);
      expect(firstNotice.isConnected).toBe(false);
    });

    it('reverts and shows the error when the request fails', async () => {
      apiFetch.mockResolvedValue({ items: [item('a')], nextCursor: null });
      apiSend.mockRejectedValue(new Error('boom'));
      renderWithOrg(<NotificationsPage />);
      await userEvent.click(await screen.findByRole('button', { name: `Mark as read: ${TEXT}` }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Something went wrong. Please try again.',
      );
      expect(screen.getByRole('button', { name: `Mark as read: ${TEXT}` })).toBeEnabled();
      expect(screen.getByText('New')).toBeVisible();
      expect(screen.queryByText('Marked as read.')).toBeNull();
    });

    it('ignores a second click while the first is in flight', async () => {
      apiFetch.mockResolvedValue({ items: [item('a')], nextCursor: null });
      let release: () => void = () => {};
      apiSend.mockReturnValue(new Promise<void>((r) => (release = r)));
      renderWithOrg(<NotificationsPage />);
      const button = await screen.findByRole('button', { name: `Mark as read: ${TEXT}` });
      // Both clicks hit the same node before React re-renders, so only the ref guard can stop #2.
      act(() => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      expect(apiSend).toHaveBeenCalledTimes(1);
      // Optimistic state while the request is pending.
      expect(screen.getByText('Marked as read.')).toBeVisible();
      expect(screen.queryByText('New')).toBeNull();
      await act(async () => release());
    });

    it('renders a hostile display name as literal text', async () => {
      const evil = '<img src=x onerror=alert(1)>';
      apiFetch.mockResolvedValue({
        items: [
          item('a', {
            payload: { ...item('x').payload, kind: 'GIVE_AWAY' },
            names: { owner: evil },
          }),
        ],
        nextCursor: null,
      });
      const { container } = renderWithOrg(<NotificationsPage />);
      expect(
        await screen.findByText(`${evil} is offering their shift Sat 24 Oct, 10:00–18:00.`),
      ).toBeVisible();
      expect(container.querySelector('img')).toBeNull();
    });
  });

  it('loads more with the cursor', async () => {
    apiFetch.mockImplementation((path: string) =>
      Promise.resolve(
        path.includes('cursor=c1')
          ? {
              items: [
                item('b', {
                  type: 'OFFER_EXPIRED',
                  payload: { ...item('x').payload, role: 'owner' },
                }),
              ],
              nextCursor: null,
            }
          : { items: [item('a')], nextCursor: 'c1' },
      ),
    );
    renderWithOrg(<NotificationsPage />);
    await screen.findByText(/New shift available/);
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText(/Your offer for .* expired\./)).toBeVisible();
    expect(screen.getByText(/New shift available/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('shows an error when loading fails', async () => {
    apiFetch.mockRejectedValue(new Error('x'));
    renderWithOrg(<NotificationsPage />);
    expect(
      await screen.findByText('Could not load notifications. Please try again.'),
    ).toBeVisible();
  });
});
