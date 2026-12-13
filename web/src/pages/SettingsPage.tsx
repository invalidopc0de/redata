import Nav from '@/components/Nav';
import { ApiTokensSection } from '@/components/ApiTokensSection';

/**
 * User settings: a real route (/settings) and the home for the user's
 * settings — API tokens today, more sections tomorrow. It inherits the wall
 * like every app route: the server's wall answers an anonymous navigation
 * with the login redirect, and the client's 401 wrapper sends a session
 * that expired mid-visit back to login — so the page is authenticated-only
 * without re-implementing a guard.
 */
function SettingsPage() {
  return (
    <div className="flex h-dvh flex-col">
      <Nav />
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-2xl px-4 py-6">
          <h1 className="text-lg font-semibold tracking-tight">
            User Settings
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Your account and API access.
          </p>
          <ApiTokensSection />
        </div>
      </main>
    </div>
  );
}

export default SettingsPage;
