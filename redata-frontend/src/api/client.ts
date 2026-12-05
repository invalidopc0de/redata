import { cacheExchange, createClient, fetchExchange } from '@urql/core';

// Same-origin /query: in-cluster the Go server serves the frontend and the
// API from one container; for local frontend-only dev, Vite proxies /query
// to localhost:8080 (see vite.config.ts).
export const client = createClient({
  url: '/query',
  exchanges: [cacheExchange, fetchExchange],
});
