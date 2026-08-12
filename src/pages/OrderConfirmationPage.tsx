import { Check, PackageCheck, ArrowRight, ShieldCheck } from 'lucide-react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { money } from '../lib/format';
import type { Order } from '../types';

const STATE_LABELS: Record<string, { label: string; color: string }> = {
  PAID:            { label: 'Payment confirmed', color: '#276a36' },
  PAYMENT_PENDING: { label: 'Payment processing', color: '#b45309' },
  CREATED:         { label: 'Awaiting payment', color: '#4a5568' },
};

export default function OrderConfirmationPage() {
  const { id } = useParams();
  const location = useLocation();
  const order = (location.state as { order?: Order } | null)?.order;
  const paymentState = order?.payment_state || 'PAID';
  const stateInfo = STATE_LABELS[paymentState] || STATE_LABELS['PAID'];

  return (
    <div className="confirmation-page page-shell">
      <div className="confirmation-mark">
        <Check />
      </div>

      <p className="eyebrow accent">ORDER PLACED</p>
      <h1>THE PAIR<br />IS YOURS.</h1>

      <p>Your UPI payment has been received. You'll receive a confirmation email shortly.</p>

      <div className="confirmation-card">
        <PackageCheck />
        <div>
          <span>Order reference</span>
          <strong>{order?.order_number || `Order #${id}`}</strong>
        </div>
        {order && (
          <div>
            <span>Order total</span>
            <strong>{money(order.total)}</strong>
          </div>
        )}
        <div>
          <span>Payment</span>
          <strong style={{ color: stateInfo.color }}>{stateInfo.label}</strong>
        </div>
        <div>
          <span>Fulfilment</span>
          <strong>{order?.status || 'Confirmed'}</strong>
        </div>
      </div>

      <p className="confirmation-security">
        <ShieldCheck size={13} />
        Secured by Cashfree Payments · PCI-DSS Level 1 compliant
      </p>

      <div className="confirmation-actions">
        <Link className="button dark" to="/account?tab=orders">
          Track your order <ArrowRight />
        </Link>
        <Link className="button outline" to="/shop">Keep exploring</Link>
      </div>
    </div>
  );
}
