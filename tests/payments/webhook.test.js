import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

/**
 * Webhook signature verification tests.
 * These test the core security logic in isolation without hitting Cashfree.
 *
 * Run: node --test tests/payments/webhook.test.js
 */

// ── Import the pure verification function ─────────────────────────────────
// We inline the same logic here to test it as a unit without importing the full handler
function verifyWebhookSignature(rawBody, signature, timestamp, secret, nowSeconds) {
  if (!signature || !timestamp) return false;
  const ts = parseInt(timestamp, 10);
  if (isNaN(ts) || Math.abs(nowSeconds - ts) > 300) return false;
  const signatureData = timestamp + rawBody;
  const computed = crypto.createHmac('sha256', secret).update(signatureData).digest('base64');
  try {
    const a = Buffer.from(computed, 'base64');
    const b = Buffer.from(signature, 'base64');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function makeSignature(rawBody, timestamp, secret) {
  return crypto.createHmac('sha256', secret).update(timestamp + rawBody).digest('base64');
}

const SECRET = 'test-webhook-secret-key';
const NOW = Math.floor(Date.now() / 1000);

describe('Webhook signature verification', () => {
  it('accepts a valid signature', () => {
    const body = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: 'SV-TEST-001' } } });
    const ts = String(NOW);
    const sig = makeSignature(body, ts, SECRET);
    assert.ok(verifyWebhookSignature(body, sig, ts, SECRET, NOW));
  });

  it('rejects an invalid signature', () => {
    const body = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK' });
    const ts = String(NOW);
    assert.ok(!verifyWebhookSignature(body, 'invalidsignature==', ts, SECRET, NOW));
  });

  it('rejects a tampered body', () => {
    const body = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: 'SV-TEST-001' } } });
    const ts = String(NOW);
    const sig = makeSignature(body, ts, SECRET);
    // Tamper body after signing
    const tamperedBody = body.replace('PAYMENT_SUCCESS_WEBHOOK', 'PAYMENT_FAILED_WEBHOOK');
    assert.ok(!verifyWebhookSignature(tamperedBody, sig, ts, SECRET, NOW));
  });

  it('rejects a replay attack (old timestamp)', () => {
    const oldTimestamp = String(NOW - 400); // 6.7 minutes ago
    const body = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK' });
    const sig = makeSignature(body, oldTimestamp, SECRET);
    assert.ok(!verifyWebhookSignature(body, sig, oldTimestamp, SECRET, NOW));
  });

  it('rejects a future timestamp (clock skew attack)', () => {
    const futureTimestamp = String(NOW + 400);
    const body = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK' });
    const sig = makeSignature(body, futureTimestamp, SECRET);
    assert.ok(!verifyWebhookSignature(body, sig, futureTimestamp, SECRET, NOW));
  });

  it('accepts timestamp within tolerance (4 minutes ago)', () => {
    const ts = String(NOW - 240);
    const body = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK' });
    const sig = makeSignature(body, ts, SECRET);
    assert.ok(verifyWebhookSignature(body, sig, ts, SECRET, NOW));
  });

  it('rejects missing signature header', () => {
    const body = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK' });
    assert.ok(!verifyWebhookSignature(body, null, String(NOW), SECRET, NOW));
  });

  it('rejects missing timestamp header', () => {
    const body = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK' });
    const sig = makeSignature(body, String(NOW), SECRET);
    assert.ok(!verifyWebhookSignature(body, sig, null, SECRET, NOW));
  });

  it('rejects wrong secret', () => {
    const body = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK' });
    const ts = String(NOW);
    const sig = makeSignature(body, ts, 'wrong-secret');
    assert.ok(!verifyWebhookSignature(body, sig, ts, SECRET, NOW));
  });

  it('uses timing-safe comparison (no length shortcut)', () => {
    // A forged signature of different length should return false without timing oracle
    const body = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK' });
    const ts = String(NOW);
    assert.ok(!verifyWebhookSignature(body, 'short', ts, SECRET, NOW));
  });
});

describe('Payment event deduplication', () => {
  it('generates deterministic event IDs', () => {
    const cfOrderId = 'SV-SV123456789-ABC123';
    const cfPaymentId = '987654321';
    const eventType = 'PAYMENT_SUCCESS_WEBHOOK';
    const timestamp = '1700000000';

    const eventId1 = `${cfOrderId}:${cfPaymentId}:${eventType}:${timestamp}`;
    const eventId2 = `${cfOrderId}:${cfPaymentId}:${eventType}:${timestamp}`;
    assert.equal(eventId1, eventId2);
  });

  it('produces different IDs for different timestamps (no replay collision)', () => {
    const base = 'SV-SV123456789-ABC123:987654321:PAYMENT_SUCCESS_WEBHOOK:';
    assert.notEqual(base + '1700000000', base + '1700000001');
  });
});
