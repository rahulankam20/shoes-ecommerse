import { useEffect, useState } from 'react';
import { ArrowLeft, Check, ShieldCheck } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useCart } from '../contexts/CartContext';
import { useAuth } from '../contexts/AuthContext';
import { authHeaders, money } from '../lib/format';
import { openCashfreeCheckout } from '../lib/cashfree';
import type { Address } from '../types';

const emptyAddress: Address = {
  label: 'Home',
  full_name: '',
  phone: '',
  line1: '',
  line2: '',
  city: '',
  state: '',
  postal_code: '',
  is_default: true,
};

type CheckoutStep = 'form' | 'opening_gateway' | 'error';

export default function CheckoutPage() {
  const { items, mrpTotal, discount, shipping, total, clearCart } = useCart();
  const { user, profile } = useAuth();
  const [address, setAddress] = useState<Address>({
    ...emptyAddress,
    full_name: profile?.full_name || '',
    phone: profile?.phone || '',
  });
  const [email, setEmail] = useState(user?.email || '');
  const [saved, setSaved] = useState<Address[]>([]);
  const [error, setError] = useState('');
  const [step, setStep] = useState<CheckoutStep>('form');
  const navigate = useNavigate();

  useEffect(() => {
    authHeaders()
      .then((headers) => fetch('/api/addresses', { headers }))
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => {
        setSaved(list);
        const primary = list.find((item: Address) => item.is_default);
        if (primary) setAddress(primary);
      })
      .catch(() => setSaved([]));
  }, []);

  if (!items.length) {
    return (
      <div className="page-shell empty-page">
        <h1>Your cart is empty.</h1>
        <Link className="button dark" to="/shop">Return to shop</Link>
      </div>
    );
  }

  const update = (key: keyof Address, value: string | boolean) =>
    setAddress((cur) => ({ ...cur, [key]: value }));

  const busy = step !== 'form';

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');

    // Client-side format validation (server re-validates everything)
    if (
      !/^\S+@\S+\.\S+$/.test(email) ||
      !address.full_name ||
      !/^\d{10}$/.test(address.phone.replace(/\D/g, '')) ||
      !address.line1 ||
      !address.city ||
      !address.state ||
      !/^\d{6}$/.test(address.postal_code)
    ) {
      return setError('Check your email, 10-digit phone, full address and 6-digit PIN code.');
    }

    setStep('opening_gateway');

    try {
      // ── Step 1: Create order on our backend ───────────────────────────────
      // Backend validates everything server-side and calls Cashfree API
      const response = await fetch('/api/payments/create-order', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({
          items: items.map((item) => ({
            productId: item.product.id,
            size: item.size,
            quantity: item.quantity,
          })),
          customer: { email, full_name: address.full_name, phone: address.phone, address },
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        setError(data.error || 'Checkout could not be completed. Please try again.');
        setStep('error');
        return;
      }

      const { payment_session_id, order_id } = data;

      if (!payment_session_id || !order_id) {
        setError('Payment session could not be created. Please try again.');
        setStep('error');
        return;
      }

      // Cart is cleared now — the backend has created the order
      // We clear it before redirect so if the user backs out they don't double-order
      clearCart();

      // ── Step 2: Open Cashfree UPI checkout ────────────────────────────────
      // The SDK redirects the browser to Cashfree's hosted page.
      // Cashfree will redirect back to /payment-verify/:order_id after payment.
      const returnUrl = `${window.location.origin}/payment-verify/${order_id}?cf_order_id={order_id}`;

      const result = await openCashfreeCheckout(payment_session_id, returnUrl);

      if (result.error) {
        // SDK failed to open checkout — navigate to verify page where user can check status
        setError(`Payment gateway error: ${result.error}`);
        setStep('error');
        // Navigate to verify page anyway so user can see the order status
        navigate(`/payment-verify/${order_id}`);
        return;
      }

      // result.redirected = true means browser is navigating to Cashfree
      // The component will unmount; no further action needed here

    } catch (err: any) {
      console.error('Checkout error:', err?.message);
      setError('Something went wrong. Please try again.');
      setStep('error');
    }
  };

  return (
    <div className="checkout-page page-shell">
      <Link className="back-link" to="/cart"><ArrowLeft /> Back to cart</Link>

      <div className="checkout-grid">
        <form className="checkout-form" onSubmit={submit}>
          <p className="eyebrow accent">SECURE CHECKOUT</p>
          <h1>WHERE SHOULD<br />WE SEND THEM?</h1>

          {/* UPI payment badge */}
          <div className="upi-notice">
            <ShieldCheck />
            <span>
              <strong>UPI Payment</strong>
              Pay securely via any UPI app — GPay, PhonePe, Paytm and more.
              Powered by Cashfree Payments.
            </span>
          </div>

          {/* Saved addresses */}
          {saved.length > 0 && (
            <div className="saved-addresses">
              <p>Saved addresses</p>
              {saved.map((entry) => (
                <button
                  type="button"
                  key={entry.id}
                  onClick={() => setAddress(entry)}
                  className={address.id === entry.id ? 'selected' : ''}
                >
                  <strong>{entry.label}</strong>
                  <span>{entry.line1}, {entry.city}</span>
                  {address.id === entry.id && <Check />}
                </button>
              ))}
            </div>
          )}

          <fieldset>
            <legend>Contact</legend>
            <label>
              Email address
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <div className="form-row">
              <label>
                Full name
                <input value={address.full_name} onChange={(e) => update('full_name', e.target.value)} required />
              </label>
              <label>
                Phone number
                <input inputMode="numeric" value={address.phone} onChange={(e) => update('phone', e.target.value)} required />
              </label>
            </div>
          </fieldset>

          <fieldset>
            <legend>Shipping address</legend>
            <label>
              Address line 1
              <input value={address.line1} onChange={(e) => update('line1', e.target.value)} required />
            </label>
            <label>
              Address line 2 <span>(optional)</span>
              <input value={address.line2} onChange={(e) => update('line2', e.target.value)} />
            </label>
            <div className="form-row three">
              <label>City<input value={address.city} onChange={(e) => update('city', e.target.value)} required /></label>
              <label>State<input value={address.state} onChange={(e) => update('state', e.target.value)} required /></label>
              <label>PIN code<input inputMode="numeric" value={address.postal_code} onChange={(e) => update('postal_code', e.target.value)} maxLength={6} required /></label>
            </div>
          </fieldset>

          {error && <p className="form-error" role="alert">{error}</p>}

          <button
            id="checkout-pay-button"
            className="button accent full checkout-submit"
            disabled={busy}
          >
            {step === 'opening_gateway'
              ? 'Opening UPI payment…'
              : `Pay with UPI · ${money(total)}`}
          </button>

          <p className="checkout-security-note">
            <ShieldCheck size={12} /> 256-bit encrypted · Cashfree PCI-DSS compliant
          </p>
        </form>

        <aside className="checkout-summary">
          <h2>ORDER SUMMARY</h2>
          {items.map((item) => (
            <div className="checkout-product" key={`${item.product.id}-${item.size}`}>
              <img src={item.product.images[0]} alt="" />
              <span>
                <strong>{item.product.name}</strong>
                <small>{item.product.brand} · UK {item.size} · Qty {item.quantity}</small>
              </span>
              <b>{money(Number(item.product.sale_price) * item.quantity)}</b>
            </div>
          ))}
          <div className="summary-lines">
            <div><span>MRP</span><span>{money(mrpTotal)}</span></div>
            <div className="saving"><span>Discount</span><strong>− {money(discount)}</strong></div>
            <div><span>Shipping</span><span>{shipping ? money(shipping) : 'FREE'}</span></div>
            <div className="summary-total"><strong>Total</strong><strong>{money(total)}</strong></div>
          </div>
        </aside>
      </div>
    </div>
  );
}
