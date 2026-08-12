/**
 * GET /api/payments/status?order_id=X
 *
 * Returns the current payment_state for an order.
 * Used by the frontend PaymentVerifyPage to poll after Cashfree redirect.
 *
 * Security:
 *  - Auth required
 *  - IDOR prevented: always filter by user_id = authenticated user
 *  - Never returns payment credentials, session IDs or raw payloads
 */

import supabase from '../db-client.js';

const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
};

async function getUser(req) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return null;
  const { data } = await supabase.auth.getUser(token);
  return data.user ?? null;
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: 'Please sign in to continue' });

    const orderId = Number(req.query.order_id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ error: 'Valid order_id required' });
    }

    // IDOR prevention: always scope to the authenticated user
    const { data: order, error } = await supabase
      .from('orders')
      .select('id, order_number, status, payment_state, payment_status, total, created_at')
      .eq('id', orderId)
      .eq('user_id', user.id) // ← prevents accessing other users' orders
      .maybeSingle();

    if (error) throw error;
    if (!order) return res.status(404).json({ error: 'Order not found' });

    return res.status(200).json({
      order_id: order.id,
      order_number: order.order_number,
      status: order.status,
      payment_state: order.payment_state,
      payment_status: order.payment_status,
      total: order.total,
      created_at: order.created_at,
    });

  } catch (err) {
    console.error('[payment-status] Error:', err.message);
    return res.status(500).json({ error: 'Could not fetch payment status' });
  }
}
