import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      // shadcn/ui convention: @/* → src/*
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    proxy: {
      // Forward GraphQL and the timeseries REST surface (upload) to a locally
      // running redata-server — `skaffold run` port-forwards it to :18090
      // (see skaffold.yaml); plain `go run ./cmd` defaults to 8080.
      // Override with REDATA_DEV_PROXY when the server runs elsewhere —
      // e.g. REDATA_DEV_PROXY=http://localhost:18090 bun run dev.
      '/query': process.env.REDATA_DEV_PROXY ?? 'http://localhost:8080',
      '/api': process.env.REDATA_DEV_PROXY ?? 'http://localhost:8080',
      // The docs app ships with the server (REDATA_DOCS_DIR) and is
      // served same-origin at /docs; without a docs-enabled dev server
      // the link falls through to the SPA (see docs/site/docs/development.md).
      '/docs': process.env.REDATA_DEV_PROXY ?? 'http://localhost:8080',
      // The auth routes (login handoff, callback, logout) are the server's;
      // the wall redirects browsers through them, so dev needs them proxied
      // like the rest of the server surface.
      '/auth': process.env.REDATA_DEV_PROXY ?? 'http://localhost:8080',
    },
  },
});
