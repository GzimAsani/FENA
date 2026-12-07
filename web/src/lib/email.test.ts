import { describe, expect, it } from 'vitest';
import { Email } from '@fena/shared';
import { normaliseEmail } from './email';

describe('normaliseEmail', () => {
  it('trims and lower-cases, like the server', () => {
    expect(normaliseEmail('  Alice@Example.COM ')).toBe('alice@example.com');
  });

  it('rejects what is clearly not an email', () => {
    for (const input of ['', 'alice', 'alice@', '@example.com', 'alice@example', 'a b@c.d']) {
      expect(normaliseEmail(input)).toBeNull();
    }
  });

  // The browser check must never refuse an email the server accepts.
  it('accepts every email the server schema accepts', () => {
    for (const input of ['alice@example.com', 'sean.murphy@example.ie', 'tom+shop@mail.co.uk']) {
      expect(Email.safeParse(input).success).toBe(true);
      expect(normaliseEmail(input)).toBe(Email.parse(input));
    }
  });
});
