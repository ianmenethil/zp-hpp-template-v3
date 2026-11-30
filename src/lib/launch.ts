import { createCallbackToken } from './callback-token';
import { PAYMENT_OPTIONS, type PaymentOptions } from './payment-options';
import { RETENTION_SECONDS } from './retention';
import { createFingerprint, createMupid, createTimestamp, MAKE_PAYMENT } from './zenpay';

interface LaunchDetails {
  paymentAmount: number;
  /** Who is paying. Used to fill the plugin and never stored or logged. */
  customer: { name: string; email: string; reference?: string };
  /** Any address on this Worker; the callback and redirect addresses are built on its origin. */
  workerUrl: string;
  /** The ZenPay checkout address the plugin opens. */
  checkoutUrl: string;
}

interface LaunchCredentials {
  apiKey: string;
  merchantCode: string;
  username: string;
  password: string;
  callbackTokenSecret: string;
}

/** What the browser passes to `zpPayment`. */
export interface Launch extends PaymentOptions {
  mode: typeof MAKE_PAYMENT;
  paymentAmount: number;
  merchantUniquePaymentId: string;
  timestamp: string;
  url: string;
  apiKey: string;
  merchantCode: string;
  fingerprint: string;
  callbackUrl: string;
  redirectUrl: string;
  customerName: string;
  customerEmail: string;
  customerReference: string;
}

/**
 * Creates everything the plugin needs to launch one payment (mode 0, a one-off payment), so the browser passes it straight to `zpPayment`:
 * the checkout address, API key and merchant code (the plugin's own client-side values), the payment ID, timestamp, fingerprint, signed
 * callback address, redirect address, customer fields and the payment options. The username, password and callback secret stay in the Worker.
 */
export function createLaunch(
  { paymentAmount, customer, workerUrl, checkoutUrl }: LaunchDetails,
  { apiKey, merchantCode, username, password, callbackTokenSecret }: LaunchCredentials,
): Launch {
  const payment = {
    mode: MAKE_PAYMENT,
    paymentAmount,
    merchantUniquePaymentId: createMupid(),
    timestamp: createTimestamp(),
  };
  const fingerprint = createFingerprint({ ...payment, apiKey, username, password });
  const callbackUrl = new URL('/api/v1/callback', workerUrl);
  callbackUrl.searchParams.set('t', createCallbackToken(payment, callbackTokenSecret, { expiresInSeconds: RETENTION_SECONDS }));
  return {
    ...PAYMENT_OPTIONS,
    ...payment,
    url: checkoutUrl,
    apiKey,
    merchantCode,
    fingerprint,
    callbackUrl: callbackUrl.href,
    redirectUrl: new URL('/result', workerUrl).href,
    customerName: customer.name,
    customerEmail: customer.email,
    customerReference: customer.reference || payment.merchantUniquePaymentId,
  };
}
