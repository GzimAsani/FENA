// A quick format check before asking the server, so an obvious typo gets an instant message.
// The server stays the authority: it validates every request with the shared zod schema, and this
// avoids shipping zod (~25 kB compressed) to the browser just for one field.

/** Trimmed and lower-cased, like the server does, or null when it is clearly not an email. */
export function normaliseEmail(input: string): string | null {
  const email = input.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}
