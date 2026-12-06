import { Provider } from 'urql';
import { client } from './api/client';
import Home from './pages/Home.tsx';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useSearchParams,
} from 'react-router';
import RunInfo from './pages/RunInfo.tsx';
import Explore from './pages/Explore.tsx';

// The standalone Search page merged into Runs; keep old bookmarks and
// shared links working by mapping /search?q=… onto the seeded Runs page.
function LegacySearchRedirect() {
  const [params] = useSearchParams();
  const q = params.get('q');
  return <Navigate to={q ? `/?q=${encodeURIComponent(q)}` : '/'} replace />;
}

function App() {
  return (
    <Provider value={client}>
      <BrowserRouter>
        <Routes>
          <Route index element={<Home />} />
          <Route path={'search'} element={<LegacySearchRedirect />} />
          <Route path={'run/:runId'} element={<RunInfo />} />
          <Route path={'explore'} element={<Explore />} />
          <Route path={'explore/snapshot/:code'} element={<Explore />} />
        </Routes>
      </BrowserRouter>
    </Provider>
  );
}

export default App;
