-- ============================================================
-- SOLEVAULT — Atomic Payment Processing RPC Function
-- Run AFTER 001_payment_tables.sql
-- Run in: Supabase Dashboard → SQL Editor → New Query
-- ============================================================

-- This function atomically processes a successful payment.
-- It runs entirely within one DB transaction, so:
--   - Either ALL steps succeed (order marked PAID, stock deducted, payment recorded)
--   - Or NOTHING happens (transaction rolls back on any error)
--
-- SECURITY DEFINER: runs with owner privileges (bypasses RLS for this function)
-- Caller must be authenticated; the calling API handler enforces auth.
--
-- Idempotency:
--   - If order is already PAID → returns {"status":"already_paid"} (no-op)
--   - If cf_payment_id already in payments → ON CONFLICT DO NOTHING (no dup record)
--
-- Concurrency:
--   - SELECT ... FOR UPDATE on order row prevents concurrent webhook races
--   - SELECT ... FOR UPDATE on each product row prevents oversell
--   - stock >= 0 is enforced by raising an exception before the UPDATE

CREATE OR REPLACE FUNCTION process_payment_success(
  p_order_id          BIGINT,
  p_cf_payment_id     TEXT,
  p_cashfree_order_id TEXT,
  p_payment_amount    NUMERIC,
  p_payment_method    TEXT,
  p_bank_reference    TEXT,
  p_payment_time      TIMESTAMPTZ,
  p_raw_payload       JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order       RECORD;
  v_item        RECORD;
  v_product     RECORD;
  v_current_qty INT;
  v_new_qty     INT;
BEGIN
  -- ── Step 1: Lock and re-read the order ─────────────────────────────────
  SELECT id, user_id, payment_state, total, cashfree_order_id
    INTO v_order
    FROM orders
   WHERE id = p_order_id
     FOR UPDATE;                    -- exclusive lock; concurrent webhooks queue here

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND: order % does not exist', p_order_id;
  END IF;

  -- ── Step 2: Idempotency guard ───────────────────────────────────────────
  -- If already PAID (duplicate webhook / reconcile after success), safely no-op
  IF v_order.payment_state = 'PAID' THEN
    RETURN jsonb_build_object('status', 'already_paid', 'order_id', p_order_id);
  END IF;

  -- ── Step 3: Validate state transition ──────────────────────────────────
  -- Only PAYMENT_PENDING orders should transition to PAID.
  -- FAILED orders are terminal; user must start a new order.
  IF v_order.payment_state NOT IN ('PAYMENT_PENDING') THEN
    RAISE EXCEPTION 'INVALID_STATE_TRANSITION: order % is in state %, cannot mark PAID',
      p_order_id, v_order.payment_state;
  END IF;

  -- ── Step 4: Validate cashfree_order_id binding ─────────────────────────
  IF v_order.cashfree_order_id IS DISTINCT FROM p_cashfree_order_id THEN
    RAISE EXCEPTION 'CASHFREE_ORDER_MISMATCH: order % bound to %, got %',
      p_order_id, v_order.cashfree_order_id, p_cashfree_order_id;
  END IF;

  -- ── Step 5: Validate payment amount (within ±1 paisa tolerance) ────────
  IF ABS(p_payment_amount - v_order.total) > 0.01 THEN
    RAISE EXCEPTION 'AMOUNT_MISMATCH: order % expected ₹%, Cashfree paid ₹%',
      p_order_id, v_order.total, p_payment_amount;
  END IF;

  -- ── Step 6: Lock products and deduct stock atomically ──────────────────
  FOR v_item IN
    SELECT oi.product_id, oi.size, oi.quantity
      FROM order_items oi
     WHERE oi.order_id = p_order_id
  LOOP
    -- Lock this product row; concurrent purchases of same item queue here
    SELECT id, stock
      INTO v_product
      FROM products
     WHERE id = v_item.product_id
       FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PRODUCT_NOT_FOUND: product % in order %',
        v_item.product_id, p_order_id;
    END IF;

    -- Current stock for this size (JSONB field)
    v_current_qty := COALESCE((v_product.stock ->> v_item.size)::INT, 0);

    IF v_current_qty < v_item.quantity THEN
      RAISE EXCEPTION 'INSUFFICIENT_STOCK: product % size % has % units, need %',
        v_item.product_id, v_item.size, v_current_qty, v_item.quantity;
    END IF;

    v_new_qty := v_current_qty - v_item.quantity;

    -- Atomic stock deduction (JSONB field update)
    UPDATE products
       SET stock = jsonb_set(
             stock,
             ARRAY[v_item.size],
             to_jsonb(v_new_qty),
             false           -- do not create key if missing
           )
     WHERE id = v_item.product_id;
  END LOOP;

  -- ── Step 7: Record successful payment ──────────────────────────────────
  -- ON CONFLICT on cf_payment_id: idempotent – duplicate webhooks skip insert
  INSERT INTO payments (
    order_id, cashfree_order_id, cf_payment_id, payment_method,
    payment_amount, currency, payment_status,
    bank_reference, payment_time, raw_payload
  ) VALUES (
    p_order_id, p_cashfree_order_id, p_cf_payment_id, p_payment_method,
    p_payment_amount, 'INR', 'SUCCESS',
    p_bank_reference, p_payment_time, p_raw_payload
  )
  ON CONFLICT (cf_payment_id) DO NOTHING;

  -- ── Step 8: Mark order PAID ────────────────────────────────────────────
  UPDATE orders
     SET payment_state = 'PAID',
         payment_status = 'PAID',
         payment_method = COALESCE(p_payment_method, 'UPI'),
         status         = 'Confirmed',
         updated_at     = now()
   WHERE id = p_order_id;

  -- ── All steps succeeded ─────────────────────────────────────────────────
  RETURN jsonb_build_object(
    'status',     'ok',
    'order_id',   p_order_id,
    'paid_at',    now()
  );

  -- On any RAISE EXCEPTION above: Postgres auto-rolls back the transaction.
  -- Stock is NOT deducted, payment is NOT recorded, order stays PAYMENT_PENDING.
END;
$$;

-- Grant execute to service role (used by our API handlers)
-- The anon role must NOT have execute rights on this function.
GRANT EXECUTE ON FUNCTION process_payment_success TO service_role;
REVOKE EXECUTE ON FUNCTION process_payment_success FROM anon, authenticated;

-- ============================================================
-- Verify
-- ============================================================
-- SELECT routine_name, routine_type FROM information_schema.routines
-- WHERE routine_name = 'process_payment_success';
