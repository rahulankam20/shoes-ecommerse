import { Check, PackageCheck, ArrowRight } from 'lucide-react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { money } from '../lib/format';
import type { Order } from '../types';

export default function OrderConfirmationPage() {
  const { id } = useParams();
  const location = useLocation();
  const order = (location.state as { order?: Order } | null)?.order;
  return <div className="confirmation-page page-shell"><div className="confirmation-mark"><Check /></div><p className="eyebrow accent">ORDER PLACED</p><h1>THE PAIR<br />IS YOURS.</h1><p>Your demo order has been recorded. No payment was collected.</p><div className="confirmation-card"><PackageCheck /><div><span>Order reference</span><strong>{order?.order_number || `Order #${id}`}</strong></div>{order && <div><span>Order total</span><strong>{money(order.total)}</strong></div>}<div><span>Status</span><strong>Placed</strong></div></div><div className="confirmation-actions"><Link className="button dark" to="/account?tab=orders">Track your order <ArrowRight /></Link><Link className="button outline" to="/shop">Keep exploring</Link></div></div>;
}
