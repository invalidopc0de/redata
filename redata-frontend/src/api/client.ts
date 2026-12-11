import { createClient, fetchExchange } from '@urql/core';

// The wall's client side (auth design): /query answers 401 when the
// session is gone — or was never established. Any 401 from the transport
// sends the browser to the login handoff, remembering where it was. This
// doubles as the boot check: the first query of a session-less load IS the
// check, so no separate session endpoint is needed. The guard keeps the
// login page itself from looping.
const wallFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  if (
    response.status === 401 &&
    !window.location.pathname.startsWith('/login')
  ) {
    const target = encodeURIComponent(
      window.location.pathname + window.location.search,
    );
    window.location.assign(`/login?target=${target}`);
  }
  return response;
};

// Same-origin /query: in-cluster the Go server serves the frontend and the
// API from one container; for local frontend-only dev, Vite proxies /query
// to localhost:8080 (see vite.config.ts).
//
// No cacheExchange on purpose: the UI must always reflect server state, the
// query surface is small, and urql's document cache never expires entries on
// its own — with it, refetches after mutations served stale results (the
// e2e suite caught exactly that). If instant-paint caching is ever wanted,
// re-add cacheExchange with a 'cache-and-network' requestPolicy and explicit
// invalidation after every mutation.
export const client = createClient({
  url: '/query',
  exchanges: [fetchExchange],
  // @urql/core v6 defaults queries to GraphQL-over-GET when the URL fits
  // ('within-url-limit'). This app wants the conventional POST transport —
  // queries/variables stay out of access logs and proxy URLs, and the
  // e2e request captures filter on the POST body.
  preferGetMethod: false,
  fetch: wallFetch,
});
