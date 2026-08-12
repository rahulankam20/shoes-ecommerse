import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Clock, RefreshCw, XCircle } from 'lucide-react';
import { authHeaders } from '../lib/format';
import type { PaymentState } from '../types';

type VerifyState = 'checking' | 'PAID' | 'FAILED' | 'CANCELLED' | 'EXPIRED' | 'PAYMENT_PENDING' | 'error';

const MAX_ATTEMPTS = 12;
const POLL_INTERVAL_MS = 2500;
const INITIAL_DELAY_MS = 1800; // Brief delay to let webhook process

export default function PaymentVerifyPage() {
  const { orderId } = useParams<{ orderId: string }>();
  const navigate = useNavigate();
  const [verifyState, setVerifyState] = useState<VerifyState>('checking');
  const [attempts, setAttempts] = useState(0);
  const [orderNumber, setOrderNumber] = useState('');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!orderId) {
      navigate('/');
      return;
    }

    let cancelled = false;
    let attemptCount = 0;

    const poll = async () => {
      if (cancelled) return;

      try {
        const headers = await authHeaders();
        const res = await fetch(`/api/payments/status?order_id=${orderId}`, { headers });

        if (!res.ok) {
          // Network/auth error — retry
          attemptCount++;
          setAttempts(attemptCount);
          if (attemptCount < MAX_ATTEMPTS && !cancelled) {
            timerRef.current = setTimeout(poll, POLL_INTERVAL_MS);
          } else {
            setVerifyState('PAYMENT_PENDING');
          }
          return;
        }

        const data = await res.json();
        if (data.order_number) setOrderNumber(data.order_number);

        const state = data.payment_state as PaymentState;

        if (state === 'PAID') {
          // Payment confirmed — navigate to confirmation with order data
          navigate(`/order-confirmation/${orderId}`, {
            state: { order: data, fromPayment: true },
            replace: true,
          });
          return;
        }

        if (state === 'FAILED' || state === 'CANCELLED' || state === 'EXPIRED') {
          setVerifyState(state);
          return;
        }

        // Still pending — continue polling
        attemptCount++;
        setAttempts(attemptCount);

        if (attemptCount >= MAX_ATTEMPTS) {
          // Give up polling — show "processing" state (reconciliation will fix it)
          setVerifyState('PAYMENT_PENDING');
        } else if (!cancelled) {
          timerRef.current = setTimeout(poll, POLL_INTERVAL_MS);
        }

      } catch {
        attemptCount++;
        setAttempts(attemptCount);
        if (attemptCount < MAX_ATTEMPTS && !cancelled) {
          timerRef.current = setTimeout(poll, POLL_INTERVAL_MS);
        } else {
          setVerifyState('PAYMENT_PENDING');
        }
      }
    };

    // Initial delay before first poll (gives webhook time to process)
    timerRef.current = setTimeout(poll, INITIAL_DELAY_MS);

    return () => {
      cancelled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [orderId, navigate]);

  const retryAttempt = () => {
    setVerifyState('checking');
    setAttempts(0);
    window.location.reload();
  };

  // ── Checking / Polling state ───────────────────────────────────────────────
  if (verifyState === 'checking') {
    return (
      <div className="payment-verify-page page-shell">
        <div className="verify-content">
          <div className="verify-spinner-wrap">
            <div className="verify-spinner" aria-label="Verifying payment" />
            <div className="verify-spinner-inner" />
          </div>
          <p className="eyebrow accent">PAYMENT GATEWAY</p>
          <h1>VERIFYING<br />YOUR PAYMENT.</h1>
          <p className="verify-sub">
            Please wait while we confirm your UPI transaction.
            {attempts > 3 && <><br /><small>This is taking a moment — still checking…</small></>}
          </p>
          <div className="verify-progress">
            <div
              className="verify-progress-bar"
              style={{ width: `${Math.min(100, (attempts / MAX_ATTEMPTS) * 100)}%` }}
            />
          </div>
        </div>
      </div>
    );
  }

  // ── Payment pending / timed out ───────────────────────────────────────────
  if (verifyState === 'PAYMENT_PENDING') {
    return (
      <div className="payment-verify-page page-shell">
        <div className="verify-content">
          <div className="verify-icon-wrap pending">
            <Clock size={36} />
          </div>
          <p className="eyebrow accent">PAYMENT PROCESSING</p>
          <h1>ALMOST<br />THERE.</h1>
          <p className="verify-sub">
            Your payment is being processed by your bank. This may take a few minutes.
            Your order <strong>{orderNumber && `#${orderNumber}`}</strong> has been reserved.
          </p>
          <div className="verify-actions">
            <Link className="button dark" to="/account?tab=orders">View my orders <RefreshCw size={14} /></Link>
            <Link className="button outline" to="/shop">Continue shopping</Link>
          </div>
          <p className="verify-note">
            If payment was debited, your order will be confirmed automatically.
            Check orders page in 5–10 minutes.
          </p>
        </div>
      </div>
    );
  }

  // ── Payment failed ─────────────────────────────────────────────────────────
  if (verifyState === 'FAILED') {
    return (
      <div className="payment-verify-page page-shell">
        <div className="verify-content">
          <div className="verify-icon-wrap failed">
            <XCircle size={36} />
          </div>
          <p className="eyebrow" style={{ color: '#e53e3e' }}>PAYMENT FAILED</p>
          <h1>PAYMENT<br />UNSUCCESSFUL.</h1>
          <p className="verify-sub">
            Your UPI payment could not be processed. No amount has been charged.
            Please try again with a different UPI ID or app.
          </p>
          <div className="verify-actions">
            <Link className="button accent" to="/checkout">Try again</Link>
            <Link className="button outline" to="/cart">Back to cart</Link>
          </div>
        </div>
      </div>
    );
  }

  // ── Payment cancelled ──────────────────────────────────────────────────────
  if (verifyState === 'CANCELLED') {
    return (
      <div className="payment-verify-page page-shell">
        <div className="verify-content">
          <div className="verify-icon-wrap cancelled">
            <AlertCircle size={36} />
          </div>
          <p className="eyebrow accent">PAYMENT CANCELLED</p>
          <h1>PAYMENT<br />CANCELLED.</h1>
          <p className="verify-sub">
            You cancelled the payment. Your cart items are still available.
          </p>
          <div className="verify-actions">
            <Link className="button dark" to="/cart">Return to cart</Link>
            <Link className="button outline" to="/shop">Keep shopping</Link>
          </div>
        </div>
      </div>
    );
  }

  // ── Payment expired ────────────────────────────────────────────────────────
  if (verifyState === 'EXPIRED') {
    return (
      <div className="payment-verify-page page-shell">
        <div className="verify-content">
          <div className="verify-icon-wrap cancelled">
            <Clock size={36} />
          </div>
          <p className="eyebrow accent">SESSION EXPIRED</p>
          <h1>PAYMENT<br />EXPIRED.</h1>
          <p className="verify-sub">
            The payment session timed out. Please place a new order to try again.
          </p>
          <div className="verify-actions">
            <Link className="button dark" to="/checkout">New checkout</Link>
            <Link className="button outline" to="/account?tab=orders">My orders</Link>
          </div>
        </div>
      </div>
    );
  }

  // ── Generic error / fallback ───────────────────────────────────────────────
  return (
    <div className="payment-verify-page page-shell">
      <div className="verify-content">
        <div className="verify-icon-wrap failed">
          <AlertCircle size={36} />
        </div>
        <p className="eyebrow accent">VERIFICATION ERROR</p>
        <h1>SOMETHING<br />WENT WRONG.</h1>
        <p className="verify-sub">
          We could not verify your payment status. Please check your orders page.
        </p>
        <div className="verify-actions">
          <button className="button dark" onClick={retryAttempt}>
            <RefreshCw size={14} /> Try again
          </button>
          <Link className="button outline" to="/account?tab=orders">My orders</Link>
        </div>
      </div>
    </div>
  );
}
