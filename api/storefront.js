import supabase from './db-client.js';

const addDiscount = (product) => ({
  ...product,
  discount: Math.round(((Number(product.mrp) - Number(product.sale_price)) / Number(product.mrp)) * 100),
});

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const [brandsResult, categoriesResult, productsResult] = await Promise.all([
      supabase.from('brands').select('*').eq('active', true).order('sort_order', { ascending: true }),
      supabase.from('categories').select('*').eq('active', true).order('sort_order', { ascending: true }),
      supabase.from('products').select('*').order('popularity', { ascending: false }).limit(40),
    ]);
    if (brandsResult.error) throw brandsResult.error;
    if (categoriesResult.error) throw categoriesResult.error;
    if (productsResult.error) throw productsResult.error;
    const products = (productsResult.data ?? []).map(addDiscount);
    const brands = (brandsResult.data ?? []).map((brand) => ({
      ...brand,
      product_count: products.filter((product) => product.brand_slug === brand.slug).length,
      hero_image: products.find((product) => product.brand_slug === brand.slug)?.images?.[0] || null,
    }));
    return res.status(200).json({
      brands,
      categories: categoriesResult.data ?? [],
      featured: products.filter((product) => product.featured).slice(0, 8),
      deals: [...products].sort((a, b) => b.discount - a.discount).slice(0, 4),
    });
  } catch (err) {
    console.error('Storefront API error:', err);
    return res.status(500).json({ error: err.message });
  }
}
