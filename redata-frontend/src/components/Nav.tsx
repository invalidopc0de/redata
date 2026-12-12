import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { useQuery } from 'urql';
import { meQuery } from '@/api/operations';
import { AccountMenu } from './AccountMenu';
import { NewRunAction } from './NewRunAction';
import ShortcutGuide from './ShortcutGuide';

import { RouterTopBar } from '@/components/shell/router-top-bar';
import { brandClasses, DocsLink } from '@/components/shell/top-bar';

// Dense canonical app bar: brand + primary navigation, left-justified across
// the full screen width (no centered max-width column). Links keep the
// browser's native focus-visible indication (Modern Web Guidance: prefer
// native focus rings). The Docs link is a plain anchor: the docs site is a
// separate app the server mounts at /docs (REDATA_DOCS_DIR), not a
// client-side route — a full navigation is correct. The shortcuts quick
// guide (CDR item 11) sits in the right cluster, right after the Docs link.
// The New Run action closes the left group, immediately after the
// Explore link: creating a run is reachable from every page.
function Nav() {
  // The tab title and the bar's active link say where you are: /explore
  // (and the snapshot share that renders it) reads Explore, /reviews reads
  // Reviews, /settings reads User Settings, /admin reads Admin, and every
  // other route — the runs surface and the redirects that land on it —
  // reads Runs.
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
  // The admin tab renders for instance admins only (v5 design.md): the
  // wall rejects /admin for everyone else, so the tab never leads
  // anywhere for them.
  const [meState] = useQuery({ query: meQuery });
  const isAdmin = meState.data?.me?.isAdmin ?? false;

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
          {/* The account menu (the identity dropdown): settings and sign-out
              live inside it, so the right cluster ends at the user icon. The
              nav only renders inside the walled app, so the menu is an
              authenticated-only surface. */}
          <AccountMenu />
        </>
      }
    />
  );
}

export default Nav;
