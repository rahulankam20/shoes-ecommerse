import supabase from './db-client.js';

const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
};

const withDiscount = (product) => ({
  ...product,
  discount: Math.round(((Number(product.mrp) - Number(product.sale_price)) / Number(product.mrp)) * 100),
});

async function getUser(req) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return null;
  const { data } = await supabase.auth.getUser(token);
  return data.user ?? null;
}

async function requireAdmin(req) {
  const user = await getUser(req);
  if (!user) return null;
  const { data } = await supabase.from('profiles').select('role').eq('id', user.id).maybeSingle();
  return data?.role === 'admin' ? user : null;
}

const slugify = (value) => value.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    if (req.method === 'GET') {
      const { data, error } = await supabase.from('products').select('*').order('created_at', { ascending: false }).limit(250);
      if (error) throw error;
      const all = (data ?? []).map(withDiscount);

      if (req.query.id || req.query.slug) {
        const product = all.find((item) => req.query.id ? item.id === Number(req.query.id) : item.slug === req.query.slug);
        return product ? res.status(200).json(product) : res.status(404).json({ error: 'Product not found' });
      }

      const values = (value) => String(value || '').split(',').filter(Boolean).map((entry) => entry.toLowerCase());
      const brands = values(req.query.brand);
      const categories = values(req.query.category);
      const sizes = values(req.query.size);
      const genders = values(req.query.gender);
      const search = String(req.query.search || '').trim().toLowerCase();
      const minPrice = Number(req.query.minPrice || 0);
      const maxPrice = Number(req.query.maxPrice || Number.MAX_SAFE_INTEGER);
      const minDiscount = Number(req.query.discount || 0);

      let filtered = all.filter((product) => {
        const haystack = `${product.brand} ${product.name} ${product.category}`.toLowerCase();
        const productSizes = Array.isArray(product.sizes) ? product.sizes.map((size) => String(size).toLowerCase()) : [];
        return (!search || haystack.includes(search))
          && (!brands.length || brands.includes(product.brand_slug.toLowerCase()))
          && (!categories.length || categories.includes(product.category_slug.toLowerCase()))
          && (!sizes.length || sizes.some((size) => productSizes.includes(size)))
          && (!genders.length || genders.includes(product.gender.toLowerCase()))
          && Number(product.sale_price) >= minPrice
          && Number(product.sale_price) <= maxPrice
          && product.discount >= minDiscount;
      });

      const sort = String(req.query.sort || 'newest');
      if (sort === 'popular') filtered.sort((a, b) => b.popularity - a.popularity);
      if (sort === 'price-asc') filtered.sort((a, b) => Number(a.sale_price) - Number(b.sale_price));
      if (sort === 'price-desc') filtered.sort((a, b) => Number(b.sale_price) - Number(a.sale_price));
      if (sort === 'discount') filtered.sort((a, b) => b.discount - a.discount);
      return res.status(200).json(filtered);
    }

    const admin = await requireAdmin(req);
    if (!admin) return res.status(403).json({ error: 'Administrator access required' });

    if (req.method === 'POST') {
      const body = req.body ?? {};
      if (!body.brand || !body.name || !body.category || !body.mrp || !body.sale_price) {
        return res.status(400).json({ error: 'Brand, name, category, MRP and sale price are required' });
      }
      if (Number(body.sale_price) >= Number(body.mrp)) return res.status(400).json({ error: 'Sale price must be lower than MRP' });
      const record = {
        brand: body.brand,
        brand_slug: slugify(body.brand),
        name: body.name,
        slug: `${slugify(body.brand)}-${slugify(body.name)}-${Date.now().toString().slice(-5)}`,
        category: body.category,
        category_slug: slugify(body.category),
        description: body.description || '',
        images: Array.isArray(body.images) ? body.images : [],
        specifications: body.specifications || {},
        mrp: Number(body.mrp),
        sale_price: Number(body.sale_price),
        sizes: Array.isArray(body.sizes) ? body.sizes : [],
        stock: body.stock || {},
        gender: body.gender || 'Unisex',
        featured: Boolean(body.featured),
        popularity: Number(body.popularity || 0),
      };
      const { data, error } = await supabase.from('products').insert(record).select().single();
      if (error) throw error;
      return res.status(201).json(withDiscount(data));
    }

    if (req.method === 'PUT') {
      const { id, ...body } = req.body ?? {};
      if (!id) return res.status(400).json({ error: 'Product id is required' });
      const allowed = ['brand', 'name', 'category', 'description', 'images', 'specifications', 'mrp', 'sale_price', 'sizes', 'stock', 'gender', 'featured', 'popularity'];
      const updates = Object.fromEntries(Object.entries(body).filter(([key]) => allowed.includes(key)));
      if (updates.brand) updates.brand_slug = slugify(updates.brand);
      if (updates.category) updates.category_slug = slugify(updates.category);
      if (updates.mrp) updates.mrp = Number(updates.mrp);
      if (updates.sale_price) updates.sale_price = Number(updates.sale_price);
      const { data, error } = await supabase.from('products').update(updates).eq('id', Number(id)).select().single();
      if (error) throw error;
      return res.status(200).json(withDiscount(data));
    }

    if (req.method === 'DELETE') {
      const { id } = req.body ?? {};
      if (!id) return res.status(400).json({ error: 'Product id is required' });
      const { error } = await supabase.from('products').delete().eq('id', Number(id));
      if (error) throw error;
      return res.status(200).json({ ok: true });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Products API error:', err);
    return res.status(500).json({ error: err.message });
  }
}
