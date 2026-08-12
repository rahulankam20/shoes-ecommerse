export interface Product {
  id: number;
  brand: string;
  brand_slug: string;
  name: string;
  slug: string;
  category: string;
  category_slug: string;
  description: string;
  images: string[];
  specifications: Record<string, string>;
  mrp: number;
  sale_price: number;
  discount: number;
  sizes: string[];
  stock: Record<string, number>;
  gender: string;
  featured: boolean;
  popularity: number;
  created_at: string;
  wishlist_id?: number;
  preferred_size?: string;
}

export interface Brand { id: number; name: string; slug: string; description: string; product_count?: number; hero_image?: string; active: boolean; }
export interface Category { id: number; name: string; slug: string; description: string; image: string; active: boolean; }
export interface CartItem { product: Product; size: string; quantity: number; }
export interface Address { id?: number; label: string; full_name: string; phone: string; line1: string; line2: string; city: string; state: string; postal_code: string; is_default: boolean; }
export interface OrderItem { id?: number; product_id: number; brand: string; product_name: string; image: string; size: string; quantity: number; mrp: number; sale_price: number; }

/** Payment state machine — authoritative state of the payment lifecycle */
export type PaymentState =
  | 'CREATED'
  | 'PAYMENT_PENDING'
  | 'PAID'
  | 'FAILED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED'
  | 'DISPUTED';

export interface Order {
  id: number;
  order_number: string;
  status: 'Placed' | 'Confirmed' | 'Shipped' | 'Delivered';
  payment_state?: PaymentState;
  cashfree_order_id?: string;
  created_at: string;
  mrp_total: number;
  discount_total: number;
  shipping_total: number;
  total: number;
  payment_method: string;
  payment_status: string;
  address: Address;
  items: OrderItem[];
  customer_name?: string;
  email?: string;
}

/** A recorded successful payment (from payments table) */
export interface Payment {
  id: number;
  order_id: number;
  cashfree_order_id: string;
  cf_payment_id?: string;
  payment_method?: string;
  payment_amount: number;
  currency: string;
  payment_status: string;
  bank_reference?: string;
  payment_time?: string;
  created_at: string;
}

/** Webhook event audit record (from payment_events table) */
export interface PaymentEvent {
  id: number;
  event_id: string;
  cashfree_order_id: string;
  event_type: string;
  processing_status: string;
  processed_at: string;
}

export interface Profile { id: string; email: string; full_name: string; phone: string; role: 'customer' | 'admin'; created_at: string; }
