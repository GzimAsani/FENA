// Redis connections for BullMQ. BullMQ 6 does not bundle a Redis client and, in native ES modules,
// needs a ready-made client instance rather than connection options.
import { Redis } from 'ioredis';
import { config } from '../config.js';

/**
 * - Workers keep long blocking connections open and must retry commands forever
 *   (`maxRetriesPerRequest: null`, required by BullMQ).
 * - Producers (adding jobs) should fail fast when Redis is down, so the outbox relay can record
 *   the failure and retry later instead of hanging (`enableOfflineQueue: false`).
 */
export function createRedisConnection(role: 'worker' | 'producer', url = config.REDIS_URL) {
  return new Redis(url, {
    maxRetriesPerRequest: role === 'worker' ? null : 1,
    enableOfflineQueue: role === 'worker',
  });
}
