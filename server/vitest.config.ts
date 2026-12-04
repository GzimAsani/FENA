import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/setup-env.ts'],
    // Integration tests share one database: run files one after another to keep them independent.
    fileParallelism: false,
    testTimeout: 15_000,
  },
});
