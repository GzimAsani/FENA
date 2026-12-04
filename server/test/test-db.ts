// Tests run against their own database so they never touch development data.
import 'dotenv/config';

/** TEST_DATABASE_URL if set (CI), otherwise DATABASE_URL with "_test" appended to the database name. */
export function testDatabaseUrl(): string {
  if (process.env['TEST_DATABASE_URL']) return process.env['TEST_DATABASE_URL'];
  const base = process.env['DATABASE_URL'];
  if (!base) throw new Error('DATABASE_URL or TEST_DATABASE_URL must be set to run tests');
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/^\//, '').replace(/_test$/, '')}_test`;
  return url.toString();
}
