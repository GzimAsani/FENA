// All configuration comes from environment variables, validated once at startup (fail fast).
import 'dotenv/config';
import { z } from 'zod';

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  EMAIL_FROM: z.string().default('Fena Shop <orders@shop.example>'),
  API_PORT: z.coerce.number().int().default(3000),
  WEB_ORIGIN: z.string().default('http://localhost:5180'),
  ORDER_PAYMENT_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  EXPIRY_SWEEP_INTERVAL_SECONDS: z.coerce.number().int().positive().default(15),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(500),
  EMAIL_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0),
  PAYMENT_PROVIDER_DELAY_MS: z.coerce.number().int().nonnegative().default(1500),
  PAYMENT_WEBHOOK_SECRET: z.string().min(16),
  /** Where the mock provider (worker) delivers its webhooks: the API's webhook endpoint. */
  PAYMENT_WEBHOOK_URL: z.url().default('http://localhost:3000/webhooks/payment-provider'),
  /**
   * Bull Board (/admin/queues) can retry and delete jobs and has no login. Default: on in
   * development and tests, off in production. Turn it on only behind admin auth or a private network.
   */
  QUEUE_DASHBOARD_ENABLED: z.stringbool().optional(),
});

export const config = Env.parse(process.env);
export type Config = typeof config;
