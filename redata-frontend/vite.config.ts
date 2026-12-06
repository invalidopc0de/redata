import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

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
      // Forward GraphQL to a locally running redata-server (`go run ./cmd`
      // listens on 8080 by default; skaffold dev port-forwards the same).
      // Override with REDATA_DEV_PROXY when the server runs elsewhere —
      // e.g. REDATA_DEV_PROXY=http://localhost:18080 yarn dev.
      '/query': process.env.REDATA_DEV_PROXY ?? 'http://localhost:8080',
    },
  },
})
