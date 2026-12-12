import { useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useQuery } from 'urql';
import { GearIcon } from '@phosphor-icons/react';
import { meQuery } from '@/api/operations';
import { NewRunAction } from './NewRunAction';
import ShortcutGuide from './ShortcutGuide';

import { RouterTopBar } from '@/components/shell/router-top-bar';
import { brandClasses, DocsLink } from '@/components/shell/top-bar';
import { UserMenu } from '@/components/shell/user-menu';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';

// Dense canonical app bar (kit shell). The brand slot carries the re:Data
// wave-colon mark: the dots are the "re:" of the brand — an email subject
// line about data — and the burst is the data behind it. Links keep the
// browser's native focus-visible indication. The New Run action closes the
// left group, right after the nav items: creating a run is reachable from
// every page. The right cluster runs DocsLink → the shortcuts quick guide
// → the account menu (the kit's UserMenu), which carries the settings
// route and the sign-out round trip, so the bar ends at the identity chip.
// The nav only renders inside the walled app, so the menu is an
// authenticated-only surface.
function Nav() {
  // The tab title says where you are: /explore (and the snapshot share
  // that renders it) reads Explore, /reviews reads Reviews, /settings
  // reads User Settings, /admin reads Admin, and every other route — the
  // runs surface and the redirects that land on it — reads Runs.
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = pathname.startsWith('/explore')
      ? 'Explore — re:Data'
      : pathname.startsWith('/reviews')
        ? 'Reviews — re:Data'
        : pathname.startsWith('/settings')
          ? 'User Settings — re:Data'
          : pathname.startsWith('/admin')
            ? 'Admin — re:Data'
            : 'Runs — re:Data';
  }, [pathname]);

  // The Admin tab renders for instance admins only (v5 design.md): the
  // wall rejects /admin for everyone else, so the tab never leads
  // anywhere for them. The same query feeds the account chip's identity.
  const [meState] = useQuery({ query: meQuery });
  const me = meState.data?.me;
  const isAdmin = me?.isAdmin ?? false;
  const navigate = useNavigate();

  return (
    <RouterTopBar
      brand={
        <Link to="/" className={brandClasses}>
          <svg
            viewBox="0 0 40 32"
            className="h-5 w-auto shrink-0"
            fill="none"
            aria-hidden="true"
          >
            <circle cx="5" cy="12" r="2.4" fill="currentColor" />
            <circle cx="5" cy="20" r="2.4" fill="currentColor" />
            <path
              d="M11 16 L14.2 16 L16.8 8.5 L19.4 23.5 L21.9 13 L24.3 16.5 L26.9 6.5 L29.6 16 L35 16"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span>
            <span className="text-chart-2">re:</span>Data
          </span>
        </Link>
      }
      navItems={[
        { label: 'Runs', to: '/', end: true },
        { label: 'Explore', to: '/explore' },
        { label: 'Reviews', to: '/reviews' },
        ...(isAdmin ? [{ label: 'Admin', to: '/admin' }] : []),
      ]}
      actions={<NewRunAction />}
      right={
        <>
          <DocsLink href="/docs/" />
          <ShortcutGuide />
          {/* The chip carries the display identity — name, else email,
              else the subject for sessions whose auth user row is thin —
              and the menu's label pairs it with the subject, the one
              identity that never changes. */}
          <UserMenu
            name={(me?.name || me?.email || me?.subject) ?? ''}
            sublabel={me?.subject}
            loading={!me}
            onSignOut={() => {
              window.location.href = '/auth/logout';
            }}
          >
            <DropdownMenuItem onClick={() => navigate('/settings')}>
              <GearIcon aria-hidden />
              Settings
            </DropdownMenuItem>
          </UserMenu>
        </>
      }
    />
  );
}

export default Nav;
