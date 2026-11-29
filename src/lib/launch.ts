import { createZpCallbackUrlToken, createZpFingerprint, ZP_PLUGIN_MODE } from '@zp-hcp/server';
import { createZpMupid, createZpTimestamp, type ZpAuthoriseParams } from '@zp-hcp/shared';
import { PAYMENT_OPTIONS } from './payment-options';
import { RETENTION_SECONDS } from './retention';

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

/**
 * Creates everything the plugin needs to launch one payment (mode 0, a one-off payment), so the browser passes it straight to `zpPayment`:
 * the checkout address, API key and merchant code (the plugin's own client-side values), the payment ID, timestamp, fingerprint, signed
 * callback address, redirect address, customer fields and the payment options. The username, password and callback secret stay in the Worker.
 */
export function createLaunch(
  { paymentAmount, customer, workerUrl, checkoutUrl }: LaunchDetails,
  { apiKey, merchantCode, username, password, callbackTokenSecret }: LaunchCredentials,
): ZpAuthoriseParams {
  const payment = {
    mode: ZP_PLUGIN_MODE.MakePayment,
    paymentAmount,
    merchantUniquePaymentId: createZpMupid(),
    timestamp: createZpTimestamp(),
  };
  const { fingerprint, message } = createZpFingerprint({ ...payment, apiKey, username, password });
  if (!fingerprint) throw new Error(`Could not create the fingerprint: ${message ?? 'no reason given'}`);
  const callbackUrl = new URL('/api/v1/callback', workerUrl);
  callbackUrl.searchParams.set('t', createZpCallbackUrlToken(payment, callbackTokenSecret, { expiresInSeconds: RETENTION_SECONDS }));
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
