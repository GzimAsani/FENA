// Runs in every test worker before the test files are imported, so db.ts connects to the test DB.
import { testDatabaseUrl, testRedisUrl } from './test-db.js';

process.env['DATABASE_URL'] = testDatabaseUrl();
process.env['REDIS_URL'] = testRedisUrl();
process.env['NODE_ENV'] = 'test';
