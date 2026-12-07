import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The end-to-end tests run their own API on another port (e2e/playwright.config.ts).
const apiTarget = process.env['API_PROXY_TARGET'] ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5180,
    // Same-origin calls in dev (and `vite preview`): /api/* is forwarded to the Fastify API.
    proxy: { '/api': { target: apiTarget, rewrite: (p) => p.replace(/^\/api/, '') } },
  },
});
