import { useCallback, useEffect, useState } from 'react';
import { Edit3, PackageSearch, Plus, RefreshCcw, ShoppingBag, Tags, Trash2, Users, X, CreditCard, AlertCircle } from 'lucide-react';
import { authHeaders, money } from '../lib/format';
import { ErrorState, LoadingState } from '../components/StatePanel';
import type { Brand, Category, Order, Product, Profile } from '../types';

type Tab = 'products' | 'orders' | 'taxonomy' | 'users';

const emptyProduct = {
  brand: '', name: '', category: '', description: '',
  images: [''], specifications: { Upper: '', Sole: '', Colour: '' },
  mrp: 0, sale_price: 0, sizes: ['7', '8', '9', '10'],
  stock: { '7': 5, '8': 5, '9': 5, '10': 5 }, gender: 'Unisex', featured: false, popularity: 0,
};

const PAYMENT_STATE_STYLE: Record<string, { label: string; color: string }> = {
  PAID:            { label: 'PAID',     color: '#276a36' },
  PAYMENT_PENDING: { label: 'PENDING',  color: '#b45309' },
  FAILED:          { label: 'FAILED',   color: '#c53030' },
  CANCELLED:       { label: 'CANCELLED',color: '#718096' },
  EXPIRED:         { label: 'EXPIRED',  color: '#718096' },
  REFUNDED:        { label: 'REFUNDED', color: '#4a5568' },
  CREATED:         { label: 'CREATED',  color: '#4a5568' },
};

export default function AdminPage() {
  const [tab, setTab] = useState<Tab>('products');
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [users, setUsers] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Partial<Product> | null>(null);
  const [taxonomyName, setTaxonomyName] = useState('');
  const [taxonomyType, setTaxonomyType] = useState<'brands' | 'categories'>('brands');
  const [reconciling, setReconciling] = useState(false);
  const [reconcileResult, setReconcileResult] = useState<string>('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const headers = await authHeaders();
      const [p, o, b, c, u] = await Promise.all([
        fetch('/api/products'),
        fetch('/api/orders?admin=true', { headers }),
        fetch('/api/brands'),
        fetch('/api/categories'),
        fetch('/api/users', { headers }),
      ]);
      if (!p.ok || !o.ok || !b.ok || !c.ok || !u.ok) throw new Error('Could not load admin data');
      setProducts(await p.json());
      setOrders(await o.json());
      setBrands(await b.json());
      setCategories(await c.json());
      setUsers(await u.json());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Admin error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const api = async (url: string, method: string, body: object) => {
    const response = await fetch(url, { method, headers: await authHeaders(), body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Action failed');
    return result;
  };

  const saveProduct = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editing) return;
    try {
      await api('/api/products', editing.id ? 'PUT' : 'POST', editing);
      setEditing(null); load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Unable to save'); }
  };

  const deleteProduct = async (id: number) => {
    if (!confirm('Delete this product?')) return;
    await api('/api/products', 'DELETE', { id }); load();
  };

  const updateOrder = async (id: number, status: string) => {
    await api('/api/orders', 'PUT', { id, status }); load();
  };

  const addTaxonomy = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!taxonomyName.trim()) return;
    await api(`/api/${taxonomyType}`, 'POST', { name: taxonomyName });
    setTaxonomyName(''); load();
  };

  const deleteTaxonomy = async (type: 'brands' | 'categories', id: number) => {
    await api(`/api/${type}`, 'DELETE', { id }); load();
  };

  const updateRole = async (id: string, role: string) => {
    await api('/api/users', 'PUT', { id, role }); load();
  };

  const reconcilePayments = async () => {
    setReconciling(true);
    setReconcileResult('');
    try {
      const res = await fetch('/api/payments/reconcile', {
        method: 'POST',
        headers: await authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Reconciliation failed');
      const { reconciled_count, results } = data;
      const paid = results?.filter((r: any) => r.action === 'reconciled_paid').length || 0;
      setReconcileResult(`Checked ${reconciled_count} pending orders · ${paid} newly confirmed`);
      if (paid > 0) load();
    } catch (err) {
      setReconcileResult(err instanceof Error ? err.message : 'Reconciliation failed');
    } finally {
      setReconciling(false);
    }
  };

  return (
    <div className="admin-page page-shell">
      <header className="admin-head">
        <div>
          <p className="eyebrow accent">SOLEVAULT OPERATIONS</p>
          <h1>ADMIN CONSOLE.</h1>
        </div>
        <button className="button outline" onClick={load}><RefreshCcw /> Refresh</button>
      </header>

      <nav className="admin-tabs">
        {([
          ['products', PackageSearch, 'Products'],
          ['orders', ShoppingBag, 'Orders'],
          ['taxonomy', Tags, 'Brands & categories'],
          ['users', Users, 'Users'],
        ] as const).map(([key, Icon, label]) => (
          <button className={tab === key ? 'active' : ''} onClick={() => setTab(key)} key={key}>
            <Icon />{label}
          </button>
        ))}
      </nav>

      {loading ? <LoadingState /> : error ? <ErrorState message={error} retry={load} /> : (
        <section className="admin-panel">

          {/* ── Products tab ────────────────────────────────────────────── */}
          {tab === 'products' && <>
            <div className="panel-heading">
              <div><h2>PRODUCTS</h2><p>{products.length} products in the vault</p></div>
              <button className="button dark" onClick={() => setEditing(emptyProduct as Partial<Product>)}>
                <Plus /> Add product
              </button>
            </div>
            <div className="admin-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Product</th><th>Category</th><th>Pricing</th><th>Stock</th><th>Featured</th><th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((product) => (
                    <tr key={product.id}>
                      <td>
                        <div className="table-product">
                          <img src={product.images[0]} alt="" />
                          <span><strong>{product.name}</strong><small>{product.brand}</small></span>
                        </div>
                      </td>
                      <td>{product.category}<small>{product.gender}</small></td>
                      <td>
                        <strong>{money(product.sale_price)}</strong>
                        <small><s>{money(product.mrp)}</s> · {product.discount}% off</small>
                      </td>
                      <td>{Object.values(product.stock).reduce((s, v) => s + Number(v), 0)} units</td>
                      <td>{product.featured ? 'Yes' : 'No'}</td>
                      <td>
                        <div className="table-actions">
                          <button onClick={() => setEditing(product)} aria-label="Edit"><Edit3 /></button>
                          <button onClick={() => deleteProduct(product.id)} aria-label="Delete"><Trash2 /></button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>}

          {/* ── Orders tab ──────────────────────────────────────────────── */}
          {tab === 'orders' && <>
            <div className="panel-heading">
              <div>
                <h2>ORDERS</h2>
                <p>{orders.length} customer orders</p>
              </div>
              <div className="panel-heading-actions">
                <button
                  className="button outline"
                  onClick={reconcilePayments}
                  disabled={reconciling}
                  title="Check Cashfree for any pending orders whose webhooks may have been missed"
                >
                  <CreditCard size={14} />
                  {reconciling ? 'Reconciling…' : 'Reconcile payments'}
                </button>
              </div>
            </div>
            {reconcileResult && (
              <div className="reconcile-result">
                <AlertCircle size={14} />
                {reconcileResult}
              </div>
            )}
            <div className="admin-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Customer</th>
                    <th>Items</th>
                    <th>Total</th>
                    <th>Payment</th>
                    <th>Fulfilment</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((order) => {
                    const ps = order.payment_state || 'CREATED';
                    const psStyle = PAYMENT_STATE_STYLE[ps] || { label: ps, color: '#4a5568' };
                    return (
                      <tr key={order.id}>
                        <td>
                          <strong>{order.order_number}</strong>
                          <small>{new Date(order.created_at).toLocaleDateString('en-IN')}</small>
                          {order.cashfree_order_id && (
                            <small title="Cashfree order ID" style={{ fontFamily: 'monospace', fontSize: 9 }}>
                              {order.cashfree_order_id}
                            </small>
                          )}
                        </td>
                        <td>{order.customer_name}<small>{order.email}</small></td>
                        <td>{order.items.length}</td>
                        <td>{money(order.total)}</td>
                        <td>
                          <span
                            className="payment-state-badge"
                            style={{ color: psStyle.color, borderColor: psStyle.color }}
                          >
                            {psStyle.label}
                          </span>
                        </td>
                        <td>
                          <select
                            value={order.status}
                            onChange={(e) => updateOrder(order.id, e.target.value)}
                          >
                            {['Placed', 'Confirmed', 'Shipped', 'Delivered'].map((s) => (
                              <option key={s}>{s}</option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>}

          {/* ── Taxonomy tab ────────────────────────────────────────────── */}
          {tab === 'taxonomy' && <>
            <div className="panel-heading">
              <div><h2>BRANDS & CATEGORIES</h2><p>Control storefront navigation</p></div>
            </div>
            <form className="inline-admin-form" onSubmit={addTaxonomy}>
              <select value={taxonomyType} onChange={(e) => setTaxonomyType(e.target.value as 'brands' | 'categories')}>
                <option value="brands">Brand</option>
                <option value="categories">Category</option>
              </select>
              <input value={taxonomyName} onChange={(e) => setTaxonomyName(e.target.value)} placeholder={`New ${taxonomyType === 'brands' ? 'brand' : 'category'} name`} />
              <button className="button dark">Add</button>
            </form>
            <div className="taxonomy-grid">
              <div>
                <h3>BRANDS</h3>
                {brands.map((b) => (
                  <div key={b.id}><span>{b.name}</span><button onClick={() => deleteTaxonomy('brands', b.id)}><Trash2 /></button></div>
                ))}
              </div>
              <div>
                <h3>CATEGORIES</h3>
                {categories.map((c) => (
                  <div key={c.id}><span>{c.name}</span><button onClick={() => deleteTaxonomy('categories', c.id)}><Trash2 /></button></div>
                ))}
              </div>
            </div>
          </>}

          {/* ── Users tab ───────────────────────────────────────────────── */}
          {tab === 'users' && <>
            <div className="panel-heading">
              <div><h2>USERS</h2><p>{users.length} registered profiles</p></div>
            </div>
            <div className="admin-table-wrap">
              <table>
                <thead>
                  <tr><th>Name</th><th>Email</th><th>Joined</th><th>Role</th></tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td>{u.full_name || 'No name'}</td>
                      <td>{u.email}</td>
                      <td>{new Date(u.created_at).toLocaleDateString('en-IN')}</td>
                      <td>
                        <select value={u.role} onChange={(e) => updateRole(u.id, e.target.value)}>
                          <option value="customer">Customer</option>
                          <option value="admin">Admin</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>}
        </section>
      )}

      {/* ── Product edit modal ─────────────────────────────────────────── */}
      {editing && (
        <div className="modal-backdrop">
          <form className="product-modal" onSubmit={saveProduct}>
            <div className="modal-head">
              <div>
                <p className="eyebrow accent">INVENTORY</p>
                <h2>{editing.id ? 'EDIT PRODUCT' : 'ADD PRODUCT'}</h2>
              </div>
              <button type="button" onClick={() => setEditing(null)}><X /></button>
            </div>
            <div className="modal-fields">
              <label>Brand
                <select value={editing.brand || ''} onChange={(e) => setEditing({ ...editing, brand: e.target.value })} required>
                  <option value="">Select brand</option>
                  {brands.map((b) => <option key={b.id}>{b.name}</option>)}
                </select>
              </label>
              <label>Name<input value={editing.name || ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} required /></label>
              <label>Category
                <select value={editing.category || ''} onChange={(e) => setEditing({ ...editing, category: e.target.value })} required>
                  <option value="">Select category</option>
                  {categories.map((c) => <option key={c.id}>{c.name}</option>)}
                </select>
              </label>
              <label>Gender
                <select value={editing.gender || 'Unisex'} onChange={(e) => setEditing({ ...editing, gender: e.target.value })}>
                  <option>Men</option><option>Women</option><option>Unisex</option>
                </select>
              </label>
              <label>MRP<input type="number" min="1" value={editing.mrp || ''} onChange={(e) => setEditing({ ...editing, mrp: Number(e.target.value) })} required /></label>
              <label>Sale price<input type="number" min="1" value={editing.sale_price || ''} onChange={(e) => setEditing({ ...editing, sale_price: Number(e.target.value) })} required /></label>
              <label className="span-two">Description<textarea value={editing.description || ''} onChange={(e) => setEditing({ ...editing, description: e.target.value })} /></label>
              <label className="span-two">Image URLs (one per line)
                <textarea value={(editing.images || []).join('\n')} onChange={(e) => setEditing({ ...editing, images: e.target.value.split('\n').filter(Boolean) })} required />
              </label>
              <label className="span-two">Sizes (comma separated)
                <input value={(editing.sizes || []).join(', ')} onChange={(e) => {
                  const sizes = e.target.value.split(',').map((v) => v.trim()).filter(Boolean);
                  setEditing({ ...editing, sizes, stock: Object.fromEntries(sizes.map((s) => [s, editing.stock?.[s] || 5])) });
                }} />
              </label>
              <label>Stock per size
                <input type="number" min="0" value={Object.values(editing.stock || {})[0] || 0} onChange={(e) => setEditing({ ...editing, stock: Object.fromEntries((editing.sizes || []).map((s) => [s, Number(e.target.value)])) })} />
              </label>
              <label className="checkbox">
                <input type="checkbox" checked={Boolean(editing.featured)} onChange={(e) => setEditing({ ...editing, featured: e.target.checked })} />
                Featured product
              </label>
            </div>
            <button className="button accent full">Save product</button>
          </form>
        </div>
      )}
    </div>
  );
}
