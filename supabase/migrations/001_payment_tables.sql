-- ============================================================
-- SOLEVAULT — Cashfree Payment Gateway Migration
-- Run this in: Supabase Dashboard → SQL Editor → New Query
-- ============================================================

-- 1. New columns on existing `orders` table
-- payment_state: explicit state machine (CREATED, PAYMENT_PENDING, PAID, FAILED, CANCELLED, EXPIRED, REFUNDED)
-- cashfree_order_id: the merchant order_id sent to Cashfree (our SV-... reference)
-- payment_session_id: Cashfree payment session (frontend checkout token)
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_state TEXT NOT NULL DEFAULT 'CREATED';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cashfree_order_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_session_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cashfree_order_id_expires_at TIMESTAMPTZ;

-- Unique index: each Cashfree order_id maps to exactly one internal order
CREATE UNIQUE INDEX IF NOT EXISTS orders_cashfree_order_id_uidx
  ON orders(cashfree_order_id)
  WHERE cashfree_order_id IS NOT NULL;

-- Performance indexes
CREATE INDEX IF NOT EXISTS orders_payment_state_idx ON orders(payment_state);
CREATE INDEX IF NOT EXISTS orders_user_id_created_idx ON orders(user_id, created_at DESC);

-- 2. `payments` table — one row per successful payment
-- Stores the authoritative payment record after Cashfree webhook + verification
CREATE TABLE IF NOT EXISTS payments (
  id                BIGSERIAL PRIMARY KEY,
  order_id          BIGINT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  cashfree_order_id TEXT NOT NULL,
  cf_payment_id     TEXT,           -- Cashfree's internal payment identifier
  payment_method    TEXT,           -- e.g. 'UPI', 'CARD'
  payment_amount    NUMERIC(12,2) NOT NULL,
  currency          TEXT NOT NULL DEFAULT 'INR',
  payment_status    TEXT NOT NULL,  -- 'SUCCESS', 'FAILED'
  bank_reference    TEXT,           -- UTR / transaction reference
  payment_time      TIMESTAMPTZ,
  raw_payload       JSONB,          -- full Cashfree payment object (audit)
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Prevent duplicate payment records for the same Cashfree payment
  UNIQUE(cf_payment_id)
);

CREATE INDEX IF NOT EXISTS payments_order_id_idx ON payments(order_id);
CREATE INDEX IF NOT EXISTS payments_cashfree_order_id_idx ON payments(cashfree_order_id);

-- 3. `payment_events` table — webhook deduplication + full audit trail
-- Every webhook event is recorded here BEFORE processing
-- UNIQUE constraint on event_id prevents duplicate processing
CREATE TABLE IF NOT EXISTS payment_events (
  id                 BIGSERIAL PRIMARY KEY,
  event_id           TEXT NOT NULL UNIQUE, -- dedup key: cfOrderId:cfPaymentId:eventType:timestamp
  cashfree_order_id  TEXT NOT NULL,
  event_type         TEXT NOT NULL,        -- PAYMENT_SUCCESS_WEBHOOK, PAYMENT_FAILED_WEBHOOK, etc.
  payload            JSONB NOT NULL,       -- full raw webhook payload
  processed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  processing_status  TEXT NOT NULL DEFAULT 'processing'
    CHECK (processing_status IN ('processing','processed','verification_failed','order_not_found','rpc_error','unhandled_event_type','already_processed'))
);

CREATE INDEX IF NOT EXISTS payment_events_cashfree_order_id_idx ON payment_events(cashfree_order_id);
CREATE INDEX IF NOT EXISTS payment_events_processed_at_idx ON payment_events(processed_at DESC);

-- 4. `refunds` table — future refund support
-- Linked to original payment; idempotent via cashfree_refund_id
CREATE TABLE IF NOT EXISTS refunds (
  id                BIGSERIAL PRIMARY KEY,
  payment_id        BIGINT NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  order_id          BIGINT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  cashfree_refund_id TEXT,          -- Cashfree refund ID (set after initiation)
  refund_amount     NUMERIC(12,2) NOT NULL,
  refund_reason     TEXT,
  refund_status     TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (refund_status IN ('PENDING','INITIATED','SUCCESS','FAILED','CANCELLED')),
  initiated_by      TEXT,           -- user_id or 'admin' who triggered refund
  raw_payload       JSONB,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(cashfree_refund_id)
);

CREATE INDEX IF NOT EXISTS refunds_order_id_idx ON refunds(order_id);
CREATE INDEX IF NOT EXISTS refunds_payment_id_idx ON refunds(payment_id);

-- ============================================================
-- Verify migration
-- ============================================================
-- SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'orders' AND column_name IN ('payment_state','cashfree_order_id','payment_session_id');
-- SELECT table_name FROM information_schema.tables WHERE table_name IN ('payments','payment_events','refunds');
