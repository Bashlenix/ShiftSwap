import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { notificationPath, notificationText, type NotificationDto } from '@shiftswap/shared';
import { BellOff, CheckCheck } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { Feedback } from '../../components/Feedback';
import { Button } from '../../components/ui/button';
import { EmptyState } from '../../components/ui/empty-state';
import { PageHeader } from '../../components/ui/page-header';
import { apiFetch, apiSend } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { errorMessage } from '../../lib/error-messages';
import { cn } from '../../lib/utils';
import { orgApi, useOrg } from '../org/useOrg';
import { unreadKey } from './useUnreadCount';

interface Page {
  items: NotificationDto[];
  nextCursor: string | null;
}

const LABELS: [suffix: string, label: string][] = [
  ['/offers', 'Find extra shifts'],
  ['/me/shifts', 'My shifts'],
  ['/review', 'Offer review'],
  ['/me/requests', 'My requests'],
];

/** Same target as the email deep link; none when that is this page itself. */
function linkFor(n: NotificationDto, orgId: string): { to: string; label: string } | null {
  const to = notificationPath(orgId, n);
  const rest = to.slice(`/orgs/${orgId}`.length);
  // A link to one open offer opens just that offer.
  if (rest.startsWith('/offers/')) return { to, label: 'View shift' };
  if (rest.startsWith('/me/trades/')) return { to, label: 'View exchange request' };
  const hit = LABELS.find(([p]) => rest === p || rest.startsWith(`${p}/`));
  return hit ? { to, label: hit[1] } : null;
}

export function NotificationsPage() {
  const org = useOrg();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeKey, setNoticeKey] = useState(0);
  const [pending, setPending] = useState(false);
  // Optimistically read ids, until the refetch confirms them; the ref stops double submits.
  const [readIds, setReadIds] = useState<ReadonlySet<string>>(new Set());
  const inFlight = useRef(new Set<string>());

  const key = ['notifications', org.organizationId];
  const query = useInfiniteQuery({
    queryKey: key,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      apiFetch<Page>(
        orgApi(org, `/notifications${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`),
      ),
    getNextPageParam: (last) => last.nextCursor,
  });

  async function markAllRead() {
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      await apiSend('POST', orgApi(org, '/notifications/read'));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: unreadKey(org.organizationId) }),
      ]);
      setNotice('All notifications marked as read.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  async function markOneRead(id: string) {
    if (inFlight.current.has(id)) return;
    inFlight.current.add(id);
    setError(null);
    setNotice('Marked as read.');
    setNoticeKey((k) => k + 1);
    setReadIds((prev) => new Set(prev).add(id));
    try {
      await apiSend('POST', orgApi(org, '/notifications/read'), { ids: [id] });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: unreadKey(org.organizationId) }),
      ]);
    } catch (err) {
      setReadIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      setNotice(null);
      setError(errorMessage(err));
    } finally {
      inFlight.current.delete(id);
    }
  }

  const items = query.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <section aria-labelledby="notifications-heading" className="flex flex-col gap-4">
      <PageHeader
        id="notifications-heading"
        title="Notifications"
        actions={
          <Button variant="outline" disabled={pending} onClick={markAllRead}>
            <CheckCheck aria-hidden="true" />
            Mark all as read
          </Button>
        }
      />
      <Feedback error={error} notice={notice} noticeKey={noticeKey} />
      {query.isError && <p role="alert">Could not load notifications. Please try again.</p>}
      {query.isPending && <p>Loading…</p>}
      {query.data && items.length === 0 && (
        <EmptyState icon={BellOff} title="No notifications yet." />
      )}
      {items.length > 0 && (
        <ul className="flex flex-col gap-2">
          {items.map((n) => {
            const unread = n.readAt === null && !readIds.has(n.id);
            const text = notificationText(n, org.timezone);
            const link = linkFor(n, org.organizationId);
            return (
              <li
                key={n.id}
                // Focus lands here after "Mark as read" removes its button (never on body).
                tabIndex={-1}
                className={cn(
                  'outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-card border p-4 shadow-soft',
                  unread
                    ? 'border-accent-line border-l-4 border-l-accent bg-accent-soft'
                    : 'border-line bg-surface',
                )}
              >
                <p className={unread ? 'font-semibold' : ''}>
                  {unread && (
                    <span className="mr-2 rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-on-brand">
                      New
                    </span>
                  )}
                  {text}
                </p>
                <p className="mt-1 flex flex-wrap gap-x-3 text-sm text-muted">
                  <span>{formatDateTime(n.createdAt, org.timezone)}</span>
                  {link && (
                    <Link to={link.to} className="font-medium text-accent underline">
                      {link.label}
                    </Link>
                  )}
                </p>
                {unread && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-2"
                    aria-label={`Mark as read: ${text}`}
                    onClick={(e) => {
                      e.currentTarget.closest('li')?.focus();
                      void markOneRead(n.id);
                    }}
                  >
                    Mark as read
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {query.hasNextPage && (
        <Button
          variant="outline"
          className="self-start"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          Load more
        </Button>
      )}
    </section>
  );
}
