// `npm run screenshots`: regenerates the README screenshots from the real app (same servers and
// isolated database as the end-to-end tests). Not part of the test run.
import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config.js';

export default defineConfig({
  ...base,
  testDir: './screenshots',
  reporter: 'list',
  projects: [{ name: 'screenshots', use: { ...devices['Desktop Chrome'] } }],
});
