import Nav from '@/components/Nav';
import { ReviewBoard } from '@/components/ReviewBoard';

/**
 * The reviews board (/reviews, reviews design D5): the live surface for
 * review sessions — running reviews grouped by run, the selected review's
 * verifications and checks. It inherits the wall like every app route: the
 * server's wall answers an anonymous navigation with the login redirect,
 * and the client's 401 wrapper sends a session that expired mid-visit back
 * to login — so the page is authenticated-only without re-implementing a
 * guard.
 */
function ReviewsPage() {
  return (
    <div className="flex h-dvh flex-col">
      <Nav />
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="w-full px-4 py-6">
          <h1 className="text-lg font-semibold tracking-tight">Reviews</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Review sessions against runs, live as they record.
          </p>
          <ReviewBoard />
        </div>
      </main>
    </div>
  );
}

export default ReviewsPage;
