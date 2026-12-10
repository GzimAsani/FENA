import { describe, expect, it } from 'vitest';
import { signWebhook, verifyWebhookSignature } from './signature.js';

const secret = 'test-secret-0123456789';
const body = '{"id":"evt_1","type":"charge.succeeded"}';
const now = new Date('2026-12-07T10:00:00Z');

describe('webhook signatures', () => {
  it('accepts a webhook signed with the shared secret', () => {
    const header = signWebhook(secret, body, now);
    expect(verifyWebhookSignature(secret, body, header, now)).toEqual({ ok: true });
  });

  it('rejects a changed body', () => {
    const header = signWebhook(secret, body, now);
    const tampered = body.replace('succeeded', 'failed');
    expect(verifyWebhookSignature(secret, tampered, header, now)).toEqual({
      ok: false,
      reason: 'mismatch',
    });
  });

  it('rejects a signature made with another secret', () => {
    const header = signWebhook('another-secret-0123456789', body, now);
    expect(verifyWebhookSignature(secret, body, header, now).ok).toBe(false);
  });

  it('rejects an old webhook (replay) and accepts one within the tolerance', () => {
    const header = signWebhook(secret, body, now);
    const fourMinutesLater = new Date(now.getTime() + 4 * 60_000);
    const sixMinutesLater = new Date(now.getTime() + 6 * 60_000);
    expect(verifyWebhookSignature(secret, body, header, fourMinutesLater).ok).toBe(true);
    expect(verifyWebhookSignature(secret, body, header, sixMinutesLater)).toEqual({
      ok: false,
      reason: 'timestamp_out_of_range',
    });
  });

  it.each([
    [undefined, 'missing'],
    ['', 'missing'],
    ['garbage', 'malformed'],
    ['t=abc,v1=00', 'malformed'],
    [`t=${now.getTime() / 1000},v1=xyz`, 'malformed'],
  ])('rejects header %j as %s', (header, reason) => {
    expect(verifyWebhookSignature(secret, body, header, now)).toEqual({ ok: false, reason });
  });
});
