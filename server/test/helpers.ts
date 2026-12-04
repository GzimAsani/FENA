import { buildApp, type App } from '../src/app.js';

export async function createTestApp(): Promise<App> {
  const app = await buildApp();
  await app.ready();
  return app;
}

/** Shorthand for a JSON POST through app.inject (no network, no port). */
export function postJson(app: App, url: string, body: unknown) {
  return app.inject({ method: 'POST', url, payload: body as Record<string, unknown> });
}
