// The end-to-end run gets its own database, Redis database and ports, so it never touches
// development data and can run while the dev servers are up.
import { randomBytes } from 'node:crypto';

export const E2E = {
  databaseUrl:
    process.env['E2E_DATABASE_URL'] ?? 'postgresql://fena:fena@localhost:5433/fena_orders_e2e',
  redisUrl: process.env['E2E_REDIS_URL'] ?? 'redis://localhost:6379/3',
  mailpitUrl: process.env['MAILPIT_URL'] ?? 'http://localhost:8025',
  apiPort: 3100,
  webPort: 5190,
};

/** Environment for the API and the worker: production settings, with a fast mock provider. */
export const serverEnv: Record<string, string> = {
  NODE_ENV: 'production', // also proves the production defaults (e.g. no queue dashboard)
  DATABASE_URL: E2E.databaseUrl,
  REDIS_URL: E2E.redisUrl,
  API_PORT: String(E2E.apiPort),
  WEB_ORIGIN: `http://localhost:${E2E.webPort}`,
  PAYMENT_WEBHOOK_URL: `http://localhost:${E2E.apiPort}/webhooks/payment-provider`,
  // Random per run: the API and the worker must agree, and no secret is stored in the repository.
  PAYMENT_WEBHOOK_SECRET: process.env['PAYMENT_WEBHOOK_SECRET'] ?? randomBytes(32).toString('hex'),
  PAYMENT_PROVIDER_DELAY_MS: '300',
  OUTBOX_POLL_INTERVAL_MS: '200',
  EXPIRY_SWEEP_INTERVAL_SECONDS: '1',
  EMAIL_FAILURE_RATE: '0',
  ORDER_PAYMENT_TTL_SECONDS: '600',
};
