import Nav from '@/components/Nav';
import { ReviewBoard } from '@/components/ReviewBoard';

/**
 * The reviews board (/reviews, reviews design D5 + amendment A1): the
 * live surface for review sessions — the two-pane board fills the page
 * with no page title (the nav tab is the only place marker). It inherits
 * the wall like every app route: the server's wall answers an anonymous
 * navigation with the login redirect, and the client's 401 wrapper sends
 * a session that expired mid-visit back to login — so the page is
 * authenticated-only without re-implementing a guard.
 */
function ReviewsPage() {
  return (
    <div className="flex h-dvh flex-col">
      <Nav />
      <main className="flex min-h-0 flex-1">
        <ReviewBoard />
      </main>
    </div>
  );
}

export default ReviewsPage;
