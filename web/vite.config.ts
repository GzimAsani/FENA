import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The end-to-end tests run their own API on another port (e2e/playwright.config.ts).
const apiTarget = process.env['API_PROXY_TARGET'] ?? 'http://localhost:3000';

/** Large libraries in their own files: cached by the browser across releases of our own code. */
const vendorChunk = (name: string, test: RegExp) => ({ name, test, priority: 1 });

export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            vendorChunk('react', /node_modules[\\/](react|react-dom|scheduler)[\\/]/),
            vendorChunk('mantine', /node_modules[\\/](@mantine|@floating-ui)[\\/]/),
            vendorChunk('router', /node_modules[\\/](react-router|cookie|set-cookie-parser)[\\/]/),
            vendorChunk('tanstack', /node_modules[\\/]@tanstack[\\/]/),
          ],
        },
      },
    },
  },
  server: {
    port: 5180,
    // Same-origin calls in dev (and `vite preview`): /api/* is forwarded to the Fastify API.
    proxy: { '/api': { target: apiTarget, rewrite: (p) => p.replace(/^\/api/, '') } },
  },
});
