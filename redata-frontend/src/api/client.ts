import { createClient, fetchExchange } from '@urql/core';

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
});
