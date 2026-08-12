/**
 * POST /api/payments/cashfree/webhook
 *
 * Cashfree payment webhook handler.
 *
 * Security layers:
 *  1. HMAC-SHA256 signature verification (timing-safe) — rejects spoofed webhooks
 *  2. Timestamp replay guard (±5 minutes) — rejects replayed requests
 *  3. Deduplication via payment_events table UNIQUE constraint — one processing per event
 *  4. Server-side Cashfree API verification — never trusts webhook payload alone for money
 *  5. Atomic DB transaction via process_payment_success RPC — prevents double processing
 *  6. Row-level locks inside RPC — prevents concurrent race conditions
 *  7. Never logs secrets, UPI PINs, or raw payment credentials
 *
 * Idempotency:
 *  - event_id is inserted with UNIQUE constraint before any processing
 *  - ON CONFLICT → return 200 immediately (already processed)
 *  - RPC is itself idempotent (already PAID order → no-op)
 *
 * Raw body:
 *  - In dev: Vite middleware stores req.rawBody as a Buffer before calling this handler
 *  - In production (Vercel): body stream is read directly (not pre-parsed)
 */

import crypto from 'crypto';
import supabase from '../../db-client.js';

const CF_BASE = process.env.CASHFREE_ENV === 'production'
  ? 'https://api.cashfree.com'
  : 'https://sandbox.cashfree.com';
const CF_VERSION = process.env.CASHFREE_API_VERSION || '2025-01-01';
const REPLAY_TOLERANCE_SECONDS = 300; // 5 minutes

function cfHeaders() {
  return {
    'x-client-id': process.env.CASHFREE_APP_ID,
    'x-client-secret': process.env.CASHFREE_SECRET_KEY,
    'x-api-version': CF_VERSION,
  };
}

// ── Get raw request body ────────────────────────────────────────────────────
// Must be the EXACT bytes received from Cashfree for signature to verify.
async function getRawBody(req) {
  // Vite dev middleware pre-stores this
  if (req.rawBody) {
    return Buffer.isBuffer(req.rawBody)
      ? req.rawBody.toString('utf-8')
      : String(req.rawBody);
  }
  // Production (Vercel): read from stream directly
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

// ── Webhook signature verification ─────────────────────────────────────────
// Official Cashfree spec: Base64(HMAC-SHA256(timestamp + rawBody, secret))
// https://docs.cashfree.com/docs/payment-gateway-webhooks
function verifyWebhookSignature(rawBody, signature, timestamp) {
  if (!signature || !timestamp) return false;

  // Replay attack guard: reject if timestamp outside ±5 minutes
  const now = Math.floor(Date.now() / 1000);
  const ts = parseInt(timestamp, 10);
  if (isNaN(ts) || Math.abs(now - ts) > REPLAY_TOLERANCE_SECONDS) return false;

  const webhookSecret = process.env.CASHFREE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.error('[webhook] CASHFREE_WEBHOOK_SECRET not set');
    return false;
  }

  const signatureData = timestamp + rawBody;
  const computed = crypto
    .createHmac('sha256', webhookSecret)
    .update(signatureData)
    .digest('base64');

  // Timing-safe comparison prevents timing-oracle attacks
  try {
    const a = Buffer.from(computed, 'base64');
    const b = Buffer.from(signature, 'base64');
    // Lengths must match first (timingSafeEqual requires equal length)
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// ── Verify payment with Cashfree (server-to-server) ────────────────────────
// Never trust webhook payload alone for money — always verify with Cashfree API
async function verifyCashfreePayments(cfOrderId) {
  try {
    const res = await fetch(`${CF_BASE}/pg/orders/${encodeURIComponent(cfOrderId)}/payments`, {
      method: 'GET',
      headers: cfHeaders(),
    });
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
}

// ── Update order to a terminal non-PAID state ───────────────────────────────
// Safe to call multiple times; never overwrites a PAID order
async function updateOrderTerminalState(cfOrderId, newState) {
  const { data: order } = await supabase
    .from('orders')
    .select('id, payment_state')
    .eq('cashfree_order_id', cfOrderId)
    .maybeSingle();

  if (!order) return;
  // Never downgrade from PAID
  if (order.payment_state === 'PAID') return;
  // Only transition from PAYMENT_PENDING
  if (!['PAYMENT_PENDING', 'CREATED'].includes(order.payment_state)) return;

  await supabase.from('orders').update({
    payment_state: newState,
    payment_status: newState,
    updated_at: new Date().toISOString(),
  }).eq('id', order.id)
    .eq('payment_state', order.payment_state); // Optimistic check
}

// ── Main webhook handler ───────────────────────────────────────────────────
export default async function handler(req, res) {
  // Webhooks are server-to-server — no CORS headers needed
  if (req.method !== 'POST') return res.status(405).end();

  let rawBody;
  try {
    rawBody = await getRawBody(req);
  } catch (bodyErr) {
    console.error('[webhook] Could not read request body:', bodyErr.message);
    return res.status(400).json({ error: 'Could not read request body' });
  }

  // ── Step 1: Signature verification ────────────────────────────────────────
  const signature = req.headers['x-webhook-signature'];
  const timestamp = req.headers['x-webhook-timestamp'];

  if (!verifyWebhookSignature(rawBody, signature, timestamp)) {
    // Do NOT log signature or timestamp values (potential oracle attack vector)
    console.warn('[webhook] Signature verification failed for request');
    return res.status(401).json({ error: 'Invalid signature' });
  }

  // ── Step 2: Parse payload ─────────────────────────────────────────────────
  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }

  const eventType = event?.type;
  const data = event?.data;
  const cfOrderId = data?.order?.order_id;
  const cfPaymentId = String(data?.payment?.cf_payment_id ?? '');

  if (!eventType || !cfOrderId) {
    return res.status(400).json({ error: 'Missing required event fields' });
  }

  // ── Step 3: Deduplication — insert event record first ─────────────────────
  // UNIQUE constraint on event_id: concurrent/duplicate webhooks cannot both proceed
  const eventId = `${cfOrderId}:${cfPaymentId}:${eventType}:${timestamp}`;

  const { error: dedupError } = await supabase.from('payment_events').insert({
    event_id: eventId,
    cashfree_order_id: cfOrderId,
    event_type: eventType,
    payload: event,
    processing_status: 'processing',
  });

  if (dedupError) {
    if (dedupError.code === '23505') {
      // Already processed — this is an expected duplicate delivery
      return res.status(200).json({ status: 'already_processed' });
    }
    console.error('[webhook] Event dedup insert error:', dedupError.message);
    // Return 500 so Cashfree retries (we couldn't record it, so we can't safely process it)
    return res.status(500).json({ error: 'Internal error' });
  }

  // ── Step 4: Process by event type ─────────────────────────────────────────
  try {
    if (eventType === 'PAYMENT_SUCCESS_WEBHOOK') {
      // Verify with Cashfree API — never trust webhook payload alone for money
      const cfPayments = await verifyCashfreePayments(cfOrderId);
      const successPayment = Array.isArray(cfPayments)
        ? cfPayments.find((p) => p.payment_status === 'SUCCESS')
        : null;

      if (!successPayment) {
        await supabase.from('payment_events')
          .update({ processing_status: 'verification_failed' })
          .eq('event_id', eventId);
        // Return 200 so Cashfree doesn't retry — reconciliation will handle this
        return res.status(200).json({ status: 'verification_pending' });
      }

      // Find our internal order
      const { data: order } = await supabase
        .from('orders')
        .select('id, total, payment_state')
        .eq('cashfree_order_id', cfOrderId)
        .maybeSingle();

      if (!order) {
        await supabase.from('payment_events')
          .update({ processing_status: 'order_not_found' })
          .eq('event_id', eventId);
        console.error('[webhook] Order not found for CF order:', cfOrderId);
        return res.status(200).json({ status: 'order_not_found' });
      }

      // ── Atomic payment processing via DB RPC ─────────────────────────────
      // This function handles: lock, validate, deduct stock, record payment, mark PAID
      const { error: rpcError } = await supabase.rpc('process_payment_success', {
        p_order_id: order.id,
        p_cf_payment_id: String(successPayment.cf_payment_id),
        p_cashfree_order_id: cfOrderId,
        p_payment_amount: Number(successPayment.order_amount ?? order.total),
        p_payment_method: successPayment.payment_group || 'UPI',
        p_bank_reference: successPayment.bank_reference || '',
        p_payment_time: successPayment.payment_completion_time || new Date().toISOString(),
        p_raw_payload: event,
      });

      if (rpcError) {
        console.error('[webhook] RPC error for order', order.id, ':', rpcError.message);
        await supabase.from('payment_events')
          .update({ processing_status: 'rpc_error' })
          .eq('event_id', eventId);
        // Return 200: prevents infinite Cashfree retries; reconciliation will fix it
        return res.status(200).json({ status: 'processing_error' });
      }

      await supabase.from('payment_events')
        .update({ processing_status: 'processed' })
        .eq('event_id', eventId);

    } else if (eventType === 'PAYMENT_FAILED_WEBHOOK') {
      await updateOrderTerminalState(cfOrderId, 'FAILED');
      await supabase.from('payment_events')
        .update({ processing_status: 'processed' })
        .eq('event_id', eventId);

    } else if (eventType === 'PAYMENT_USER_DROPPED_WEBHOOK') {
      await updateOrderTerminalState(cfOrderId, 'CANCELLED');
      await supabase.from('payment_events')
        .update({ processing_status: 'processed' })
        .eq('event_id', eventId);

    } else {
      // Unrecognised event type — acknowledge but don't process
      await supabase.from('payment_events')
        .update({ processing_status: 'unhandled_event_type' })
        .eq('event_id', eventId);
    }

    return res.status(200).json({ status: 'ok' });

  } catch (err) {
    // Log message only — no stack traces in production
    console.error('[webhook] Processing error:', err.message);
    // Update event record
    await supabase.from('payment_events')
      .update({ processing_status: 'rpc_error' })
      .eq('event_id', eventId)
      .catch(() => {}); // Best-effort update

    return res.status(500).json({ error: 'Internal error' });
  }
}
