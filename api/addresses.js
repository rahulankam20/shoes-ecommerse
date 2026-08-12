import supabase from './db-client.js';

const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
};

async function userFrom(req) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return null;
  const { data } = await supabase.auth.getUser(token);
  return data.user ?? null;
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    const user = await userFrom(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    if (req.method === 'GET') {
      const { data, error } = await supabase.from('addresses').select('*').eq('user_id', user.id).order('is_default', { ascending: false });
      if (error) throw error;
      return res.status(200).json(data);
    }
    if (req.method === 'POST') {
      const body = req.body ?? {};
      if (!body.full_name || !body.phone || !body.line1 || !body.city || !body.state || !body.postal_code) return res.status(400).json({ error: 'Complete all required address fields' });
      if (body.is_default) await supabase.from('addresses').update({ is_default: false }).eq('user_id', user.id);
      const { data, error } = await supabase.from('addresses').insert({ user_id: user.id, label: body.label || 'Home', full_name: body.full_name, phone: body.phone, line1: body.line1, line2: body.line2 || '', city: body.city, state: body.state, postal_code: body.postal_code, is_default: Boolean(body.is_default) }).select().single();
      if (error) throw error;
      return res.status(201).json(data);
    }
    if (req.method === 'PUT') {
      const { id, ...body } = req.body ?? {};
      if (!id) return res.status(400).json({ error: 'Address id required' });
      if (body.is_default) await supabase.from('addresses').update({ is_default: false }).eq('user_id', user.id);
      const { data, error } = await supabase.from('addresses').update(body).eq('id', Number(id)).eq('user_id', user.id).select().single();
      if (error) throw error;
      return res.status(200).json(data);
    }
    if (req.method === 'DELETE') {
      const { id } = req.body ?? {};
      const { error } = await supabase.from('addresses').delete().eq('id', Number(id)).eq('user_id', user.id);
      if (error) throw error;
      return res.status(200).json({ ok: true });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Addresses API error:', err);
    return res.status(500).json({ error: err.message });
  }
}
