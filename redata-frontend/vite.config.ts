import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      // Forward GraphQL to a locally running redata-server (skaffold dev
      // port-forwards 8080; `go run ./cmd` listens on the same port).
      '/query': 'http://localhost:8080',
    },
  },
})
