// Runs in every test worker before the test files are imported, so db.ts connects to the test DB.
import { testDatabaseUrl, testRedisUrl } from './test-db.js';

process.env['DATABASE_URL'] = testDatabaseUrl();
process.env['REDIS_URL'] = testRedisUrl();
process.env['NODE_ENV'] = 'test';

// The business and simulation settings are fixed for tests, so they do not change with the demo
// values a developer puts in server/.env (e.g. a 60-second payment window, see the README).
// Where to find the services (database, Redis, SMTP) still comes from the environment.
Object.assign(process.env, {
  ORDER_PAYMENT_TTL_SECONDS: '600',
  EXPIRY_SWEEP_INTERVAL_SECONDS: '15',
  OUTBOX_POLL_INTERVAL_MS: '500',
  EMAIL_FAILURE_RATE: '0',
  PAYMENT_PROVIDER_DELAY_MS: '1500',
});
