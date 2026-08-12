/**
 * POST /api/payments/create-order
 *
 * Authenticated endpoint that:
 *  1. Validates cart items server-side (products, sizes, stock) — never trusts client prices
 *  2. Calculates order total server-side
 *  3. Creates an internal order in PAYMENT_PENDING state
 *  4. Creates a Cashfree order using server-only credentials
 *  5. Returns only the payment_session_id (no secrets) to the frontend
 *
 * Security:
 *  - No client-supplied price, quantity, discount or product data is trusted
 *  - Cashfree credentials (APP_ID, SECRET_KEY) never leave the server
 *  - IDOR: order is always bound to the authenticated user's ID
 *  - All Cashfree API calls use process.env credentials only
 */

import crypto from 'crypto';
import supabase from '../db-client.js';

// ── Cashfree config ───────────────────────────────────────────────────────────
const CF_BASE = process.env.CASHFREE_ENV === 'production'
  ? 'https://api.cashfree.com'
  : 'https://sandbox.cashfree.com';

const CF_VERSION = process.env.CASHFREE_API_VERSION || '2025-01-01';

function cfHeaders() {
  // These variables must NEVER appear in client-side code or logs
  return {
    'x-client-id': process.env.CASHFREE_APP_ID,
    'x-client-secret': process.env.CASHFREE_SECRET_KEY,
    'x-api-version': CF_VERSION,
    'Content-Type': 'application/json',
  };
}

// ── Shared helpers (same pattern as other API files) ────────────────────────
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

// ── Handler ───────────────────────────────────────────────────────────────────
export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    // ── Auth ────────────────────────────────────────────────────────────────
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: 'Please sign in to continue' });

    const { items, customer } = req.body ?? {};

    // ── Input presence validation ───────────────────────────────────────────
    if (!Array.isArray(items) || !items.length) {
      return res.status(400).json({ error: 'Your cart is empty' });
    }
    if (
      !customer?.email ||
      !customer?.full_name ||
      !customer?.phone ||
      !customer?.address?.line1 ||
      !customer?.address?.city ||
      !customer?.address?.state ||
      !customer?.address?.postal_code
    ) {
      return res.status(400).json({ error: 'Complete all contact and shipping details' });
    }

    // ── Field format validation ─────────────────────────────────────────────
    if (!/^\S+@\S+\.\S+$/.test(String(customer.email))) {
      return res.status(400).json({ error: 'Invalid email address' });
    }
    const phone = String(customer.phone).replace(/\D/g, '');
    if (!/^\d{10}$/.test(phone)) {
      return res.status(400).json({ error: 'Phone must be 10 digits' });
    }
    if (!/^\d{6}$/.test(String(customer.address.postal_code))) {
      return res.status(400).json({ error: 'PIN code must be 6 digits' });
    }

    // ── Server-side product validation ─────────────────────────────────────
    // NEVER trust client-supplied prices, product IDs or stock numbers
    const productIds = [...new Set(items.map((item) => Number(item.productId)))];
    if (productIds.some((id) => !Number.isInteger(id) || id <= 0)) {
      return res.status(400).json({ error: 'Invalid product reference' });
    }

    const { data: products, error: productError } = await supabase
      .from('products')
      .select('id, name, brand, images, sizes, stock, mrp, sale_price')
      .in('id', productIds);
    if (productError) throw productError;

    const lineItems = [];
    for (const cartItem of items) {
      const product = products.find((p) => p.id === Number(cartItem.productId));
      // Clamp quantity 1-5 server-side; never trust client quantity
      const quantity = Math.max(1, Math.min(5, Number(cartItem.quantity || 1)));

      if (!product) {
        return res.status(400).json({ error: 'A product in your cart is no longer available' });
      }
      if (!product.sizes.includes(String(cartItem.size))) {
        return res.status(400).json({ error: `Select a valid size for ${product.name}` });
      }
      const availableStock = Number(product.stock?.[String(cartItem.size)] ?? 0);
      if (availableStock < quantity) {
        return res.status(400).json({
          error: `Only ${availableStock} unit(s) remain for ${product.name} in size ${cartItem.size}`,
        });
      }
      lineItems.push({ product, size: String(cartItem.size), quantity });
    }

    // ── Server-side price calculation ───────────────────────────────────────
    // Use DB prices exclusively — client numbers are ignored
    const mrpTotal = lineItems.reduce((sum, i) => sum + Number(i.product.mrp) * i.quantity, 0);
    const subtotal = lineItems.reduce((sum, i) => sum + Number(i.product.sale_price) * i.quantity, 0);
    const shipping = subtotal >= 3000 ? 0 : 149;
    const orderTotal = Number((subtotal + shipping).toFixed(2));

    // ── Generate unique identifiers ─────────────────────────────────────────
    const orderNumber = `SV${Date.now().toString().slice(-9)}`;
    // Cashfree order_id: our merchant reference (letters, numbers, hyphens, max 50 chars)
    const cfOrderId = `SV-${orderNumber}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    // ── Create internal order (PAYMENT_PENDING) ─────────────────────────────
    const orderRecord = {
      order_number: orderNumber,
      user_id: user.id,
      email: customer.email,
      customer_name: customer.full_name,
      phone: customer.phone,
      address: customer.address,
      payment_method: 'UPI',
      payment_status: 'PAYMENT_PENDING',
      payment_state: 'PAYMENT_PENDING',
      status: 'Placed',
      mrp_total: mrpTotal,
      discount_total: mrpTotal - subtotal,
      shipping_total: shipping,
      total: orderTotal,
      cashfree_order_id: cfOrderId,
      updated_at: new Date().toISOString(),
    };

    const { data: order, error: orderError } = await supabase
      .from('orders')
      .insert(orderRecord)
      .select()
      .single();
    if (orderError) throw orderError;

    // ── Insert order items ──────────────────────────────────────────────────
    const itemRecords = lineItems.map(({ product, size, quantity }) => ({
      order_id: order.id,
      product_id: product.id,
      brand: product.brand,
      product_name: product.name,
      image: product.images?.[0] || '',
      size,
      quantity,
      mrp: Number(product.mrp),
      sale_price: Number(product.sale_price),
    }));
    const { error: itemsError } = await supabase.from('order_items').insert(itemRecords);
    if (itemsError) {
      // Rollback: delete the incomplete order
      await supabase.from('orders').delete().eq('id', order.id);
      throw itemsError;
    }

    // ── Create Cashfree payment order ───────────────────────────────────────
    // This call is server-side only — credentials stay on the server
    const returnBase = process.env.CASHFREE_RETURN_URL_BASE || 'http://localhost:5173';

    const cfPayload = {
      order_id: cfOrderId,
      order_amount: orderTotal,
      order_currency: 'INR',
      customer_details: {
        customer_id: user.id.replace(/-/g, '').slice(0, 50), // CF max 50 chars; UUID stripped of dashes
        customer_email: customer.email,
        customer_phone: phone,
        customer_name: customer.full_name,
      },
      order_meta: {
        // {order_id} is replaced by Cashfree with their cf_order_id on redirect
        return_url: `${returnBase}/payment-verify/${order.id}?cf_order_id={order_id}`,
        // Restrict to UPI only as per requirements
        payment_methods: 'upi',
      },
      order_note: `SOLEVAULT ${orderNumber}`,
    };

    let cfData;
    try {
      const cfRes = await fetch(`${CF_BASE}/pg/orders`, {
        method: 'POST',
        headers: cfHeaders(),
        body: JSON.stringify(cfPayload),
      });
      cfData = await cfRes.json();

      if (!cfRes.ok) {
        // Log sanitised error (not the secret key)
        console.error('[create-order] Cashfree API error:', cfRes.status, cfData?.message);
        // Mark order FAILED so it doesn't stay PAYMENT_PENDING forever
        await supabase.from('orders').update({
          payment_state: 'FAILED',
          payment_status: 'CF_CREATE_FAILED',
          updated_at: new Date().toISOString(),
        }).eq('id', order.id);
        return res.status(502).json({ error: 'Payment gateway unavailable. Please try again.' });
      }
    } catch (cfErr) {
      console.error('[create-order] Cashfree fetch error:', cfErr.message);
      await supabase.from('orders').update({
        payment_state: 'FAILED',
        payment_status: 'CF_NETWORK_ERROR',
        updated_at: new Date().toISOString(),
      }).eq('id', order.id);
      return res.status(502).json({ error: 'Could not reach payment gateway. Please try again.' });
    }

    // ── Store payment_session_id and expiry ─────────────────────────────────
    await supabase.from('orders').update({
      payment_session_id: cfData.payment_session_id,
      cashfree_order_id_expires_at: cfData.order_expiry_time || null,
      updated_at: new Date().toISOString(),
    }).eq('id', order.id);

    // ── Return ONLY what the frontend needs — no secrets ───────────────────
    return res.status(201).json({
      order_id: order.id,
      order_number: orderNumber,
      payment_session_id: cfData.payment_session_id,
      amount: orderTotal,
      currency: 'INR',
    });

  } catch (err) {
    // Never log full error objects which might contain request body
    console.error('[create-order] Unexpected error:', err.message);
    return res.status(500).json({ error: 'Order could not be created. Please try again.' });
  }
}
