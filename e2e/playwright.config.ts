// Browser tests of the README tour against the real API, worker, database, queues and Mailpit.
// Run with `npm run e2e` (needs `npm run infra:up`).
import { defineConfig, devices } from '@playwright/test';
import { E2E, serverEnv } from './env.js';

export default defineConfig({
  testDir: './tests',
  // One shared database and real stock: tests run one after another.
  fullyParallel: false,
  workers: 1,
  retries: 0, // a flaky end-to-end test should fail visibly, not be retried until green
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${E2E.webPort}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    // Everything, including the full tour (it uses one-time state: a coupon, the desk stock).
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // The repeatable tests in other engines: they restore what they use, or use plenty of stock.
    { name: 'firefox', use: { ...devices['Desktop Firefox'] }, testIgnore: /tour\.spec/ },
    // Safari's engine on an iPhone profile. Needs system libraries that CI installs
    // (playwright install --with-deps); locally opt in with E2E_WEBKIT=1.
    ...(process.env['CI'] || process.env['E2E_WEBKIT']
      ? [
          {
            name: 'iphone-safari',
            use: { ...devices['iPhone 14'] },
            testMatch: [/phone\.spec/, /expiry\.spec/],
          },
        ]
      : []),
  ],
  webServer: [
    {
      name: 'api',
      command: 'npx tsx src/api.ts',
      cwd: '../server',
      url: `http://localhost:${E2E.apiPort}/ready`,
      env: serverEnv,
      timeout: 60_000,
    },
    {
      name: 'worker',
      command: 'npx tsx src/worker.ts',
      cwd: '../server',
      wait: { stdout: /worker started/ },
      env: serverEnv,
      timeout: 60_000,
    },
    {
      // The production build, served with the same /api proxy as in development.
      name: 'web',
      command: `npm run build && npx vite preview --port ${E2E.webPort} --strictPort`,
      cwd: '../web',
      url: `http://localhost:${E2E.webPort}`,
      env: { API_PROXY_TARGET: `http://localhost:${E2E.apiPort}` },
      timeout: 120_000,
    },
  ],
});
