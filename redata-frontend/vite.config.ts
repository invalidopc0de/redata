import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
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
