/**
 * POST /api/payments/reconcile
 *
 * Admin-only endpoint to reconcile PAYMENT_PENDING orders by querying Cashfree.
 * Handles cases where webhooks were missed, delayed or failed to process.
 *
 * Idempotent: safe to call multiple times. Uses process_payment_success RPC
 * which is itself idempotent.
 *
 * Security:
 *  - Admin-only (role check via profiles table)
 *  - Cashfree credentials server-side only
 *  - Never logs secrets
 */

import supabase from '../db-client.js';

const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
};

async function getUser(req) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return null;
  const { data } = await supabase.auth.getUser(token);
  return data.user ?? null;
}

async function isAdmin(user) {
  const { data } = await supabase.from('profiles').select('role').eq('id', user.id).maybeSingle();
  return data?.role === 'admin';
}

const CF_BASE = process.env.CASHFREE_ENV === 'production'
  ? 'https://api.cashfree.com'
  : 'https://sandbox.cashfree.com';
const CF_VERSION = process.env.CASHFREE_API_VERSION || '2025-01-01';

function cfHeaders() {
  return {
    'x-client-id': process.env.CASHFREE_APP_ID,
    'x-client-secret': process.env.CASHFREE_SECRET_KEY,
    'x-api-version': CF_VERSION,
  };
}

async function fetchCashfreePayments(cfOrderId) {
  const res = await fetch(`${CF_BASE}/pg/orders/${encodeURIComponent(cfOrderId)}/payments`, {
    headers: cfHeaders(),
  });
  if (!res.ok) return null;
  return res.json();
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    if (!await isAdmin(user)) return res.status(403).json({ error: 'Administrator access required' });

    // Find PAYMENT_PENDING orders with a Cashfree order ID that are > 5 minutes old
    const cutoffTime = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const { data: pendingOrders, error: fetchError } = await supabase
      .from('orders')
      .select('id, cashfree_order_id, total, payment_state')
      .eq('payment_state', 'PAYMENT_PENDING')
      .not('cashfree_order_id', 'is', null)
      .lt('created_at', cutoffTime)
      .limit(50); // Safety cap per reconcile run

    if (fetchError) throw fetchError;

    const results = [];

    for (const order of (pendingOrders || [])) {
      let result = { order_id: order.id, cashfree_order_id: order.cashfree_order_id, action: 'none' };

      try {
        const payments = await fetchCashfreePayments(order.cashfree_order_id);

        if (!payments) {
          result.action = 'cf_fetch_failed';
          results.push(result);
          continue;
        }

        const successPayment = Array.isArray(payments)
          ? payments.find((p) => p.payment_status === 'SUCCESS')
          : null;

        if (successPayment) {
          // Process via the same atomic RPC used by the webhook handler
          const { error: rpcError } = await supabase.rpc('process_payment_success', {
            p_order_id: order.id,
            p_cf_payment_id: String(successPayment.cf_payment_id),
            p_cashfree_order_id: order.cashfree_order_id,
            p_payment_amount: Number(successPayment.order_amount || order.total),
            p_payment_method: successPayment.payment_group || 'UPI',
            p_bank_reference: successPayment.bank_reference || '',
            p_payment_time: successPayment.payment_completion_time || new Date().toISOString(),
            p_raw_payload: { reconciled: true, reconciled_at: new Date().toISOString(), payment: successPayment },
          });

          result.action = rpcError ? 'rpc_error' : 'reconciled_paid';
          if (rpcError) result.rpc_error = rpcError.message;

        } else {
          // Check for a definitive failed payment
          const failedPayment = Array.isArray(payments)
            ? payments.find((p) => ['FAILED', 'CANCELLED', 'VOID'].includes(p.payment_status))
            : null;

          if (failedPayment) {
            await supabase.from('orders').update({
              payment_state: 'FAILED',
              payment_status: 'FAILED',
              updated_at: new Date().toISOString(),
            }).eq('id', order.id).eq('payment_state', 'PAYMENT_PENDING'); // Conditional to avoid overwriting PAID

            result.action = 'marked_failed';
          } else {
            result.action = 'still_pending';
          }
        }
      } catch (reconcileErr) {
        result.action = 'error';
        result.error = reconcileErr.message;
      }

      results.push(result);
    }

    return res.status(200).json({
      reconciled_count: results.length,
      timestamp: new Date().toISOString(),
      results,
    });

  } catch (err) {
    console.error('[reconcile] Error:', err.message);
    return res.status(500).json({ error: 'Reconciliation failed' });
  }
}
