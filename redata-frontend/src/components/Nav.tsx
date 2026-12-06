import { Link } from 'react-router';

// Dense app bar: brand + primary navigation. Links keep the browser's native
// focus-visible indication (Modern Web Guidance: prefer native focus rings);
// the bar itself is a bordered card-tone strip at Mira density.
function Nav() {
  return (
    <header className="border-b bg-card">
      <div className="mx-auto flex h-11 w-full max-w-[1020px] items-center gap-4 px-4">
        <Link to="/" className="font-bold tracking-tight">
          reData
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
          <Link
            to="/search"
            className="rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            Search
          </Link>
        </nav>
      </div>
    </header>
  );
}

export default Nav;
