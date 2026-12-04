// Runs in every test worker before the test files are imported, so db.ts connects to the test DB.
import { testDatabaseUrl } from './test-db.js';

process.env['DATABASE_URL'] = testDatabaseUrl();
process.env['NODE_ENV'] = 'test';
