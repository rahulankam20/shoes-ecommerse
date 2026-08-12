/**
 * Cashfree frontend SDK wrapper.
 *
 * Security notes:
 *  - NO Cashfree credentials are included here (App ID / Secret Key are server-only)
 *  - Only the payment_session_id (a short-lived token) is passed to the SDK
 *  - Mode (sandbox/production) is the only config that's frontend-visible
 *  - The SDK communicates directly with Cashfree servers — PCI compliant
 */

let cashfreeInstance: any = null;

/** Lazy-load and initialise the Cashfree JS SDK once */
async function getCashfree() {
  if (cashfreeInstance) return cashfreeInstance;
  const { load } = await import('@cashfreepayments/cashfree-js');
  const mode = (import.meta.env.VITE_CASHFREE_ENV || 'sandbox') as 'sandbox' | 'production';
  cashfreeInstance = await load({ mode });
  return cashfreeInstance;
}

export interface CheckoutResult {
  redirected: boolean;
  error?: string;
}

/**
 * Opens the Cashfree UPI checkout using the session ID returned by our backend.
 * On redirect mode (UPI / web), the browser navigates away to Cashfree's page;
 * the promise resolves with { redirected: true } before navigation completes.
 *
 * @param paymentSessionId - Short-lived token from POST /api/payments/create-order
 * @param returnUrl        - Where Cashfree redirects after payment (our /payment-verify page)
 */
export async function openCashfreeCheckout(
  paymentSessionId: string,
  returnUrl: string,
): Promise<CheckoutResult> {
  try {
    const cashfree = await getCashfree();

    const result = await cashfree.checkout({
      paymentSessionId,
      returnUrl,
    });

    if (result?.error) {
      return { redirected: false, error: result.error.message || 'Payment could not be initiated' };
    }

    if (result?.redirect) {
      return { redirected: true };
    }

    // Should not reach here for UPI (always redirects), but handle gracefully
    return { redirected: false, error: 'Unexpected checkout response. Please try again.' };
  } catch (err: any) {
    return { redirected: false, error: err?.message || 'Payment could not be initiated' };
  }
}
