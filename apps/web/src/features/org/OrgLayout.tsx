import {
  Bell,
  Building2,
  ChevronsUpDown,
  CalendarCheck,
  CalendarDays,
  CalendarPlus,
  ClipboardCheck,
  Clock,
  FileUp,
  Inbox,
  LogOut,
  ScrollText,
  Settings,
  UserRound,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useRef } from 'react';
import { Outlet, Link, useLocation, useParams } from 'react-router';
import { Wordmark } from '../../components/Brand';
import { Button } from '../../components/ui/button';
import { cn } from '../../lib/utils';
import { useLogout } from '../orgs/useLogout';
import { useMe } from '../orgs/useMe';
import { useUnreadCount } from '../notifications/useUnreadCount';
import { OrgContext, type OrgInfo } from './useOrg';

// One nav element, two shapes: a bottom tab bar on phones (icon over label, thumb reach) and a
// sidebar from `lg` up.
const navClass = ({ isActive }: { isActive: boolean }) =>
  cn(
    'relative flex h-14 min-w-16 flex-1 flex-col items-center justify-center gap-1 rounded-2xl px-1 text-[0.65rem] leading-none font-medium whitespace-nowrap motion-safe:transition-colors lg:h-auto lg:min-h-11 lg:flex-row lg:justify-start lg:gap-2.5 lg:rounded-xl lg:px-3 lg:text-sm',
    isActive ? 'text-fg lg:bg-raised' : 'text-muted hover:text-fg lg:hover:bg-raised/60',
  );

const headerLink =
  'inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-accent underline-offset-4 hover:underline';

/**
 * On phones the pills scroll sideways, so bring the current page's pill into view when the nav
 * mounts (e.g. after a deep link to Settings). No-op when nothing overflows (the lg sidebar, or
 * an employee's five tabs), so
 * it never moves the page.
 */
function revealActivePill(nav: HTMLElement | null) {
  if (!nav || nav.scrollWidth <= nav.clientWidth) return;
  const pill = nav.querySelector('[aria-current="page"]');
  if (!pill) return;
  // Scroll the nav row only. scrollIntoView would also scroll the window (the nav is fixed to
  // the bottom on phones), jumping a reader back to the top whenever the row resizes.
  const navLeft = nav.getBoundingClientRect().left + nav.clientLeft;
  const { left, right } = pill.getBoundingClientRect();
  const start = left - navLeft;
  const end = right - navLeft;
  let delta = 0;
  if (start < 0) delta = start;
  else if (end > nav.clientWidth) delta = Math.min(start, end - nav.clientWidth);
  if (delta === 0) return;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  nav.scrollTo({ left: nav.scrollLeft + delta, behavior: reduced ? 'auto' : 'smooth' });
}

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  badge?: number;
  /** Other path prefixes whose pages belong to this item (e.g. an exchange under Requests). */
  alsoCurrentFor?: string[];
}

const isUnder = (pathname: string, prefix: string) =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

/**
 * Same rule as NavLink (the path or anything below it), plus `alsoCurrentFor`. NavLink cannot
 * take a custom match, so the item is a plain Link that sets `aria-current` itself.
 */
function isCurrent(item: NavItem, pathname: string): boolean {
  return [item.to, ...(item.alsoCurrentFor ?? [])].some((p) => isUnder(pathname, p));
}

function NavGroup({ id, label, items }: { id: string; label: string; items: NavItem[] }) {
  const { pathname } = useLocation();
  return (
    <div className="flex flex-1 shrink-0 lg:flex-none lg:flex-col lg:gap-1">
      <p
        id={id}
        className="hidden px-3 pt-5 pb-1 text-xs font-semibold tracking-wider text-muted uppercase lg:block"
      >
        {label}
      </p>
      <ul aria-labelledby={id} className="flex flex-1 lg:flex-col lg:gap-1">
        {items.map((item) => {
          const { to, label: text, icon: Icon, badge } = item;
          const isActive = isCurrent(item, pathname);
          return (
            <li key={to} className="flex flex-1">
              <Link
                to={to}
                aria-current={isActive ? 'page' : undefined}
                className={navClass({ isActive })}
              >
                <span
                  className={cn(
                    'grid h-7 w-12 place-items-center rounded-full motion-safe:transition-colors lg:h-auto lg:w-auto',
                    // Filled like the primary button: the current tab is clear without relying on text shade.
                    isActive && 'bg-brand text-on-brand lg:bg-transparent lg:text-fg',
                  )}
                >
                  <Icon aria-hidden="true" className="size-5 shrink-0 lg:size-4" />
                </span>
                <span>
                  {text}
                  {badge !== undefined && (badge > 0 ? ' ' : '')}
                  {badge !== undefined && (
                    <span
                      aria-live="polite"
                      className={cn(
                        badge > 0 &&
                          'absolute top-1 left-1/2 ml-1.5 rounded-full bg-accent px-1.5 text-[0.65rem] leading-4 font-semibold text-on-brand lg:static lg:ml-0 lg:text-xs lg:leading-5',
                      )}
                    >
                      {badge > 0 ? `(${badge})` : ''}
                    </span>
                  )}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function OrgLayout() {
  const { orgId } = useParams();
  const { data, isPending, isError } = useMe();
  const logOut = useLogout();
  const unread = useUnreadCount(
    data?.memberships.some((m) => m.organizationId === orgId) ? orgId : undefined,
  );

  // Late content (the unread badge, the Team group) widens the pill row after mount; reveal again
  // on every resize until the user scrolls the page or starts using the pills themselves.
  const navTouched = useRef(false);
  const navCleanup = useRef<(() => void) | null>(null);
  const navMounted = useCallback((node: HTMLElement | null) => {
    navCleanup.current?.();
    navCleanup.current = null;
    if (!node) return;
    revealActivePill(node);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!navTouched.current) revealActivePill(node);
    });
    for (const child of Array.from(node.children)) observer.observe(child);
    // Once the reader scrolls the page, leave the pill row alone.
    const onWindowScroll = () => {
      navTouched.current = true;
    };
    window.addEventListener('scroll', onWindowScroll, { once: true, passive: true });
    navCleanup.current = () => {
      observer.disconnect();
      window.removeEventListener('scroll', onWindowScroll);
    };
  }, []);
  const touchNav = () => {
    navTouched.current = true;
  };

  if (isPending) return <p className="p-4">Loading…</p>;
  if (isError)
    return (
      <p role="alert" className="p-4">
        Could not load your organisations. Please try again.
      </p>
    );

  const membership = data.memberships.find((m) => m.organizationId === orgId);
  if (!membership) {
    return (
      <main className="mx-auto flex max-w-md flex-col items-start gap-3 p-4 pt-16">
        <h1 className="text-2xl font-semibold tracking-tight">Organisation not found</h1>
        <Link to="/orgs" className="font-medium text-accent underline">
          Switch organisation
        </Link>
      </main>
    );
  }

  const org: OrgInfo = {
    organizationId: membership.organizationId,
    membershipId: membership.membershipId,
    organizationName: membership.organizationName,
    accessLevel: membership.accessLevel,
    timezone: membership.organizationTimezone,
    offerLeadTimeMin: membership.offerLeadTimeMin,
  };
  const base = `/orgs/${org.organizationId}`;
  const manager = org.accessLevel !== 'EMPLOYEE';

  const myWork: NavItem[] = [
    { to: `${base}/me/shifts`, label: 'My shifts', icon: CalendarCheck },
    { to: `${base}/offers`, label: 'Extra shifts', icon: CalendarPlus },
    {
      to: `${base}/me/requests`,
      label: 'Requests',
      icon: Inbox,
      // An exchange's detail page is a request too.
      alsoCurrentFor: [`${base}/me/trades`],
    },
    { to: `${base}/me/availability`, label: 'Availability', icon: Clock },
    { to: `${base}/notifications`, label: 'Notifications', icon: Bell, badge: unread },
  ];
  const team: NavItem[] = [
    { to: `${base}/schedule`, label: 'Schedule', icon: CalendarDays },
    { to: `${base}/review`, label: 'Offer review', icon: ClipboardCheck },
    { to: `${base}/members`, label: 'Members', icon: Users },
    { to: `${base}/import`, label: 'Import / Export', icon: FileUp },
    { to: `${base}/audit`, label: 'Audit', icon: ScrollText },
  ];
  const admin: NavItem[] = [{ to: `${base}/settings`, label: 'Settings', icon: Settings }];

  return (
    <OrgContext.Provider value={org}>
      <div className="min-h-screen">
        <header className="sticky top-0 z-30 border-b border-line bg-page/85 backdrop-blur">
          <div className="mx-auto flex max-w-7xl items-center gap-x-3 px-4 py-1.5">
            <Wordmark compact />
            <div className="flex min-w-0 flex-1 items-center gap-1 sm:flex-none sm:gap-2 sm:border-l sm:border-line sm:pl-4">
              <Building2
                aria-hidden="true"
                className="hidden size-4 shrink-0 text-muted sm:block"
              />
              <span className="truncate font-medium">{org.organizationName}</span>
              <Link to="/orgs" className={cn(headerLink, 'min-w-11 shrink-0 justify-center')}>
                <ChevronsUpDown aria-hidden="true" className="size-4 shrink-0 sm:hidden" />
                <span className="sr-only sm:not-sr-only">Switch organisation</span>
              </Link>
            </div>
            <div className="ml-auto flex min-w-0 items-center">
              {/* The name shows at every width (truncated on phones); the prefix only from md. */}
              <span className="max-w-24 min-w-0 truncate px-1 text-sm text-muted sm:max-w-40 md:max-w-56 md:px-2">
                <span className="sr-only md:not-sr-only">Signed in as </span>
                <span className="font-medium text-fg">{data.user.name}</span>
              </span>
              <Link to="/account" className={cn(headerLink, 'min-w-11 shrink-0 justify-center')}>
                <UserRound aria-hidden="true" className="size-5 shrink-0 sm:size-4" />
                <span className="sr-only sm:not-sr-only">Account</span>
              </Link>
              <Button
                variant="ghost"
                className="min-w-11 shrink-0 px-3"
                onClick={() => void logOut()}
              >
                <LogOut aria-hidden="true" className="size-5 sm:size-4" />
                <span className="sr-only sm:not-sr-only">Log out</span>
              </Button>
            </div>
          </div>
        </header>
        <div className="mx-auto max-w-7xl lg:flex lg:gap-8 lg:px-4">
          <nav
            ref={navMounted}
            onPointerDown={touchNav}
            onWheel={touchNav}
            onKeyDown={touchNav}
            aria-label="Main"
            className="fixed inset-x-0 bottom-0 z-30 flex overflow-x-auto border-t border-line bg-surface/90 px-2 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] backdrop-blur lg:sticky lg:inset-x-auto lg:top-16 lg:bottom-auto lg:z-auto lg:w-56 lg:shrink-0 lg:flex-col lg:self-start lg:overflow-visible lg:border-0 lg:bg-transparent lg:px-0 lg:py-4 lg:backdrop-blur-none"
          >
            <NavGroup id="nav-my-work" label="My work" items={myWork} />
            {manager && <NavGroup id="nav-team" label="Team" items={team} />}
            {org.accessLevel === 'ADMIN' && <NavGroup id="nav-admin" label="Admin" items={admin} />}
          </nav>
          {/* Bottom padding keeps the last card clear of the phone tab bar. */}
          <main className="min-w-0 flex-1 px-4 pt-6 pb-28 lg:px-0 lg:py-8">
            <Outlet />
          </main>
        </div>
      </div>
    </OrgContext.Provider>
  );
}
