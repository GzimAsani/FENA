// Structured JSON logs (pino, the same logger Fastify uses); human-readable in development.
import { pino } from 'pino';
import { config } from '../config.js';

export const logger = pino({
  level: config.NODE_ENV === 'test' ? 'silent' : 'info',
  ...(config.NODE_ENV === 'development' && { transport: { target: 'pino-pretty' } }),
});
