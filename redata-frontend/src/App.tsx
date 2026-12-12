import { Provider } from 'urql';
import { client } from './api/client';
import RunBrowser from './pages/RunBrowser.tsx';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useParams,
  useSearchParams,
} from 'react-router';
import Explore from './pages/Explore.tsx';
import AdminPage from './pages/AdminPage.tsx';
import LoginPage from './pages/LoginPage.tsx';
import ReviewsPage from './pages/ReviewsPage.tsx';
import SettingsPage from './pages/SettingsPage.tsx';

// The standalone Search page merged into the runs surface; keep old
// bookmarks and shared links working by mapping /search?q=… onto the
// browser's seeded search.
function LegacySearchRedirect() {
  const [params] = useSearchParams();
  const q = params.get('q');
  return <Navigate to={q ? `/?q=${encodeURIComponent(q)}` : '/'} replace />;
}

// Run deep links (REQ-runb.deeplink): /run/:runId renders the browser with
// that run selected. The browser's URL state is the single source of
// truth, so the route seeds the `run` param (preserving any others) and
// replaces — the address a recipient sees is the browser's own.
function RunDeepLink() {
  const { runId } = useParams();
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  if (runId) next.set('run', runId);
  const query = next.toString();
  return <Navigate to={query ? `/?${query}` : '/'} replace />;
}

function App() {
  return (
    <Provider value={client}>
      <BrowserRouter>
        <Routes>
          <Route index element={<RunBrowser />} />
          <Route path={'search'} element={<LegacySearchRedirect />} />
          <Route path={'run/:runId'} element={<RunDeepLink />} />
          <Route path={'explore'} element={<Explore />} />
          <Route path={'explore/snapshot/:code'} element={<Explore />} />
          {/* The reviews board (reviews design D5): the live surface for
              review sessions, deep-linkable per review (?review=<id>). */}
          <Route path={'reviews'} element={<ReviewsPage />} />
          {/* The wall's landing: anonymous UI navigations park here with
              their target; the sign-in handoff starts the OIDC round trip. */}
          <Route path={'login'} element={<LoginPage />} />
          {/* The admin surface (v5 design.md): the access model's home.
              The server's wall rejects the path for everyone but instance
              admins; the nav tab renders for them only. */}
          <Route path={'admin'} element={<AdminPage />} />
          {/* User settings (the settings round): a real route behind the
              wall like every app route — API tokens today, the home for
              future user settings. */}
          <Route path={'settings'} element={<SettingsPage />} />
        </Routes>
      </BrowserRouter>
    </Provider>
  );
}

export default App;
