import { Link } from 'react-router';
import ShortcutGuide from './ShortcutGuide';

// Dense app bar: brand + primary navigation, left-justified across the full
// screen width (no centered max-width column). Links keep the browser's
// native focus-visible indication (Modern Web Guidance: prefer native focus
// rings); the bar itself is a bordered card-tone strip at Mira density.
// The Docs link is a plain anchor, right-justified: the docs site is a
// separate app the server mounts at /docs (REDATA_DOCS_DIR), not a
// client-side route — a full navigation is correct. The shortcuts quick
// guide (CDR item 11) sits immediately before it, right-justified with it.
function Nav() {
  return (
    <header className="border-b bg-card">
      <div className="flex h-11 w-full items-center gap-4 px-4">
        <Link to="/" className="font-bold tracking-tight">
          re:Data
        </Link>
        <nav aria-label="Main" className="flex gap-1">
          <Link
            to="/"
            className="rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            Runs
          </Link>
          <Link
            to="/explore"
            className="rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            Explore
          </Link>
        </nav>
        <ShortcutGuide />
        <a
          href="/docs/"
          className="rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          Docs
        </a>
      </div>
    </header>
  );
}

export default Nav;
