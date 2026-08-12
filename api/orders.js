import supabase from './db-client.js';

const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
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

async function attachItems(orders) {
  if (!orders.length) return [];
  const { data, error } = await supabase.from('order_items').select('*').in('order_id', orders.map((order) => order.id)).order('id', { ascending: true });
  if (error) throw error;
  return orders.map((order) => ({ ...order, items: data.filter((item) => item.order_id === order.id) }));
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: 'Please sign in to continue' });

    if (req.method === 'GET') {
      const adminView = req.query.admin === 'true' && await isAdmin(user);
      let query = supabase.from('orders').select('*, payment_state, cashfree_order_id').order('created_at', { ascending: false });
      if (!adminView) query = query.eq('user_id', user.id);
      if (req.query.id) query = query.eq('id', Number(req.query.id));
      const { data, error } = await query;
      if (error) throw error;
      return res.status(200).json(await attachItems(data ?? []));
    }

    if (req.method === 'POST') {
      const { items, customer } = req.body ?? {};
      if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Your cart is empty' });
      if (!customer?.email || !customer?.full_name || !customer?.phone || !customer?.address?.line1 || !customer?.address?.city || !customer?.address?.state || !customer?.address?.postal_code) {
        return res.status(400).json({ error: 'Complete all contact and shipping details' });
      }
      const ids = [...new Set(items.map((item) => Number(item.productId)))];
      const { data: products, error: productError } = await supabase.from('products').select('*').in('id', ids);
      if (productError) throw productError;
      const lineItems = [];
      for (const cartItem of items) {
        const product = products.find((entry) => entry.id === Number(cartItem.productId));
        const quantity = Math.max(1, Math.min(5, Number(cartItem.quantity || 1)));
        if (!product) return res.status(400).json({ error: 'A product in your cart is no longer available' });
        if (!product.sizes.includes(String(cartItem.size))) return res.status(400).json({ error: `Select a valid size for ${product.name}` });
        if (Number(product.stock?.[String(cartItem.size)] || 0) < quantity) return res.status(400).json({ error: `Only limited stock remains for ${product.name} in size ${cartItem.size}` });
        lineItems.push({ product, size: String(cartItem.size), quantity });
      }
      const mrpTotal = lineItems.reduce((sum, item) => sum + Number(item.product.mrp) * item.quantity, 0);
      const subtotal = lineItems.reduce((sum, item) => sum + Number(item.product.sale_price) * item.quantity, 0);
      const shipping = subtotal >= 3000 ? 0 : 149;
      const orderNumber = `SV${Date.now().toString().slice(-9)}`;
      const orderRecord = {
        order_number: orderNumber,
        user_id: user.id,
        email: customer.email,
        customer_name: customer.full_name,
        phone: customer.phone,
        address: customer.address,
        payment_method: 'DEMO checkout',
        payment_status: 'Not charged — demo flow',
        status: 'Placed',
        mrp_total: mrpTotal,
        discount_total: mrpTotal - subtotal,
        shipping_total: shipping,
        total: subtotal + shipping,
        updated_at: new Date().toISOString(),
      };
      const { data: order, error: orderError } = await supabase.from('orders').insert(orderRecord).select().single();
      if (orderError) throw orderError;
      const records = lineItems.map(({ product, size, quantity }) => ({ order_id: order.id, product_id: product.id, brand: product.brand, product_name: product.name, image: product.images?.[0] || '', size, quantity, mrp: Number(product.mrp), sale_price: Number(product.sale_price) }));
      const { error: itemsError } = await supabase.from('order_items').insert(records);
      if (itemsError) throw itemsError;
      await Promise.all(lineItems.map(({ product, size, quantity }) => {
        const nextStock = { ...product.stock, [size]: Number(product.stock[size]) - quantity };
        return supabase.from('products').update({ stock: nextStock }).eq('id', product.id);
      }));
      return res.status(201).json({ ...order, items: records });
    }

    if (req.method === 'PUT') {
      if (!await isAdmin(user)) return res.status(403).json({ error: 'Administrator access required' });
      const { id, status } = req.body ?? {};
      const allowed = ['Placed', 'Confirmed', 'Shipped', 'Delivered'];
      if (!id || !allowed.includes(status)) return res.status(400).json({ error: 'Valid order and status required' });
      const { data, error } = await supabase.from('orders').update({ status, updated_at: new Date().toISOString() }).eq('id', Number(id)).select().single();
      if (error) throw error;
      return res.status(200).json(data);
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Orders API error:', err);
    return res.status(500).json({ error: err.message });
  }
}
