// Runs before Playwright: a fresh, seeded database and an empty Redis database for the run.
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import pg from 'pg';
import { E2E } from '../env.js';

const url = new URL(E2E.databaseUrl);
const dbName = url.pathname.slice(1);
if (!dbName.endsWith('_e2e')) {
  throw new Error(`Refusing to reset "${dbName}": end-to-end database names must end with _e2e`);
}

const admin = new pg.Client({
  connectionString: Object.assign(new URL(url), { pathname: '/postgres' }).toString(),
});
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
await admin.query(`CREATE DATABASE "${dbName}"`);
await admin.end();

const server = fileURLToPath(new URL('../../server', import.meta.url));
const env = { ...process.env, DATABASE_URL: E2E.databaseUrl };
execSync('npx prisma migrate deploy', { cwd: server, env, stdio: 'pipe' });
execSync('npx prisma db seed', { cwd: server, env, stdio: 'pipe' });

const redis = new Redis(E2E.redisUrl);
await redis.flushdb(); // jobs left over from an earlier run
redis.disconnect();

console.log(`e2e: fresh database ${dbName}, Redis ${E2E.redisUrl}`);
