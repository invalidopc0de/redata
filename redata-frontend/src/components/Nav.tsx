import { Link } from 'react-router';

import { RouterTopBar } from '@/components/shell/router-top-bar';
import { brandClasses, DocsLink } from '@/components/shell/top-bar';

// Dense canonical app bar: brand + primary navigation, left-justified across
// the full screen width (no centered max-width column). Links keep the
// browser's native focus-visible indication (Modern Web Guidance: prefer
// native focus rings). The Docs link is a plain anchor: the docs site is a
// separate app the server mounts at /docs (REDATA_DOCS_DIR), not a
// client-side route — a full navigation is correct.
function Nav() {
  return (
    <RouterTopBar
      brand={
        <Link to="/" className={brandClasses}>
          reData
        </Link>
      }
      navItems={[
        { label: 'Runs', to: '/', end: true },
        { label: 'Explore', to: '/explore' },
      ]}
      right={<DocsLink href="/docs/" />}
    />
  );
}

export default Nav;
