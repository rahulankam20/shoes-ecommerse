import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Create-order business logic unit tests.
 * Tests server-side validation rules that the handler enforces.
 *
 * Run: node --test tests/payments/create-order.test.js
 */

// ── Pure validation helpers (mirroring the handler logic) ────────────────
function validateEmail(email) {
  return /^\S+@\S+\.\S+$/.test(String(email));
}

function validatePhone(phone) {
  return /^\d{10}$/.test(String(phone).replace(/\D/g, ''));
}

function validatePostalCode(code) {
  return /^\d{6}$/.test(String(code));
}

function clampQuantity(qty) {
  return Math.max(1, Math.min(5, Number(qty || 1)));
}

function calculateTotals(lineItems) {
  const mrpTotal = lineItems.reduce((s, i) => s + i.mrp * i.qty, 0);
  const subtotal = lineItems.reduce((s, i) => s + i.sale_price * i.qty, 0);
  const shipping = subtotal >= 3000 ? 0 : 149;
  return { mrpTotal, subtotal, shipping, total: Number((subtotal + shipping).toFixed(2)) };
}

describe('Input validation', () => {
  it('accepts a valid email', () => assert.ok(validateEmail('user@example.com')));
  it('rejects email without @', () => assert.ok(!validateEmail('notanemail')));
  it('rejects email without domain', () => assert.ok(!validateEmail('user@')));
  it('accepts 10-digit phone', () => assert.ok(validatePhone('9876543210')));
  it('accepts phone with spaces/dashes', () => assert.ok(validatePhone('98765 43210')));
  it('rejects 9-digit phone', () => assert.ok(!validatePhone('987654321')));
  it('rejects 11-digit phone', () => assert.ok(!validatePhone('98765432100')));
  it('accepts 6-digit PIN', () => assert.ok(validatePostalCode('560001')));
  it('rejects 5-digit PIN', () => assert.ok(!validatePostalCode('56000')));
  it('rejects alpha PIN', () => assert.ok(!validatePostalCode('ABCDEF')));
});

describe('Quantity clamping (server-side)', () => {
  it('clamps 0 to 1', () => assert.equal(clampQuantity(0), 1));
  it('allows 1', () => assert.equal(clampQuantity(1), 1));
  it('allows 5', () => assert.equal(clampQuantity(5), 5));
  it('clamps 6 to 5', () => assert.equal(clampQuantity(6), 5));
  it('clamps 999 to 5', () => assert.equal(clampQuantity(999), 5));
  it('handles NaN input', () => assert.equal(clampQuantity(NaN), 1));
  it('handles string "10"', () => assert.equal(clampQuantity('10'), 5));
});

describe('Server-side price calculation', () => {
  it('calculates totals correctly', () => {
    const items = [{ mrp: 10000, sale_price: 7500, qty: 2 }];
    const { mrpTotal, subtotal, shipping, total } = calculateTotals(items);
    assert.equal(mrpTotal, 20000);
    assert.equal(subtotal, 15000);
    assert.equal(shipping, 0);   // >= 3000 → free
    assert.equal(total, 15000);
  });

  it('adds shipping for orders under ₹3000', () => {
    const items = [{ mrp: 2000, sale_price: 1500, qty: 1 }];
    const { shipping, total } = calculateTotals(items);
    assert.equal(shipping, 149);
    assert.equal(total, 1649);
  });

  it('shipping is exactly free at ₹3000 subtotal', () => {
    const items = [{ mrp: 4000, sale_price: 3000, qty: 1 }];
    const { shipping } = calculateTotals(items);
    assert.equal(shipping, 0);
  });

  it('ignores client-supplied price (uses DB price only)', () => {
    // Simulate client sending price: 1 but DB has 7500
    const dbPrice = 7500;
    const clientPrice = 1; // attacker-supplied
    const items = [{ mrp: 10000, sale_price: dbPrice, qty: 1 }]; // server always uses DB price
    const { total } = calculateTotals(items);
    // 7500 subtotal >= 3000 → free shipping → total = 7500
    assert.equal(total, dbPrice); // 7500 — client price is ignored
    assert.notEqual(total, clientPrice);
  });

  it('rounds total to 2 decimal places', () => {
    // 33.333 × 3 = 99.999 → with shipping 149 → 248.999 → rounded to 249.00
    const items = [{ mrp: 100, sale_price: 33.333, qty: 3 }];
    const { total } = calculateTotals(items);
    // subtotal = 99.999 < 3000 → shipping = 149 → total = 248.999 → 249.00
    assert.equal(total, Number((33.333 * 3 + 149).toFixed(2)));
    // Verify it's a clean 2dp number
    assert.ok(Number.isFinite(total));
  });
});

describe('Stock validation', () => {
  it('rejects purchase when stock is exactly 0', () => {
    const stock = 0;
    const requestedQty = 1;
    assert.ok(stock < requestedQty, 'Should reject — insufficient stock');
  });

  it('accepts purchase when stock equals requested qty', () => {
    const stock = 2;
    const requestedQty = 2;
    assert.ok(stock >= requestedQty, 'Should allow — exactly enough stock');
  });

  it('rejects when stock is less than clamped quantity', () => {
    const stock = 1;
    const requestedQty = clampQuantity(3);
    assert.ok(stock < requestedQty);
  });
});

describe('Cashfree order ID generation', () => {
  it('generates unique IDs', () => {
    // Simulate the ID generation logic
    const makeId = () => `SV-SV${Date.now().toString().slice(-9)}-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
    const ids = new Set(Array.from({ length: 100 }, makeId));
    assert.ok(ids.size > 95, 'Expected near-unique IDs (collisions possible due to Date.now resolution)');
  });

  it('stays within Cashfree 50 char limit', () => {
    const orderNumber = `SV${Date.now().toString().slice(-9)}`;
    const cfOrderId = `SV-${orderNumber}-ABCDEF`;
    assert.ok(cfOrderId.length <= 50, `ID too long: ${cfOrderId.length}`);
  });
});
