/**
 * Type declarations for @cashfreepayments/cashfree-js
 * The package ships a JS dist without bundled .d.ts for all exports.
 * This shim provides the types used by src/lib/cashfree.ts.
 */
declare module '@cashfreepayments/cashfree-js' {
  interface CashfreeOptions {
    mode: 'sandbox' | 'production';
  }

  interface CheckoutOptions {
    paymentSessionId: string;
    returnUrl?: string;
    /** Optional redirect target (for drop-in checkout) */
    redirectTarget?: '_modal' | '_self' | '_blank';
  }

  interface CheckoutResult {
    redirect?: boolean;
    error?: {
      message: string;
      type?: string;
      code?: string;
    };
    paymentDetails?: {
      paymentMessage: string;
    };
  }

  interface CashfreeInstance {
    checkout(options: CheckoutOptions): Promise<CheckoutResult>;
  }

  export function load(options: CashfreeOptions): Promise<CashfreeInstance>;
}
