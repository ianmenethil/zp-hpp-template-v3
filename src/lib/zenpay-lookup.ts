import * as z from 'zod';
import { type Outcome, outcomeFromLookup } from './payment-status';

// Parsed leniently: ZenPay's real answers differ from its published spec, so numbers may arrive as text and ids as numbers.
// Fields read from the `Payments_GetByUniqueId` capture: paymentStatus, baseAmount, paymentReference, merchantUniquePaymentId.
const lookupSchema = z.looseObject({
  paymentStatus: z.string(),
  baseAmount: z.union([z.number(), z.string()]).optional(),
  paymentReference: z.union([z.string(), z.number()]).optional(),
  merchantUniquePaymentId: z.string().optional(),
});

/** What ZenPay's own record of a payment says. */
interface LookupResult {
  outcome: Outcome;
  /** Whether ZenPay's base amount (and payment ID, when it sends one) equal the Worker's. A final outcome is only to be trusted when this is true. */
  matches: boolean;
  /** ZenPay's status text, for the log. */
  paymentStatus: string;
  paymentReference: string | null;
}

const cents = (amount: number) => Math.round(amount * 100);

/**
 * Asks ZenPay's REST API for a payment by the Worker's own payment ID. The API needs the API key and the basic-auth username and
 * password together. Returns `null` when ZenPay has no such payment (404), cannot be reached or answers something unreadable.
 */
export async function lookupPayment(
  env: CloudflareBindings,
  { mupid, amount }: { mupid: string; amount: number },
): Promise<LookupResult | null> {
  let response: Response;
  try {
    response = await fetch(`${env.ZENPAY_API_URL}/v2/payments/uniqueId/${encodeURIComponent(mupid)}`, {
      headers: { 'Api-Key': env.ZENPAY_API_KEY, Authorization: `Basic ${btoa(`${env.ZENPAY_USERNAME}:${env.ZENPAY_PASSWORD}`)}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    console.warn(`lookup failed: payment ${mupid} ZenPay could not be reached`);
    return null;
  }
  // The HTTP status tells a missing payment (404) apart from wrong credentials (401, or 403 with the permission off).
  if (!response.ok) {
    console.warn(`lookup failed: payment ${mupid} ZenPay answered ${response.status}`);
    return null;
  }
  const body = lookupSchema.safeParse(await response.json().catch(() => undefined));
  if (!body.success) {
    console.warn(`lookup failed: payment ${mupid} ZenPay's answer could not be read`);
    return null;
  }
  const { paymentStatus, baseAmount, paymentReference, merchantUniquePaymentId } = body.data;
  const sameAmount = baseAmount !== undefined && cents(Number(baseAmount)) === cents(amount);
  const samePayment = merchantUniquePaymentId === undefined || merchantUniquePaymentId === mupid;
  return {
    outcome: outcomeFromLookup(paymentStatus),
    matches: sameAmount && samePayment,
    paymentStatus,
    paymentReference: paymentReference === undefined ? null : String(paymentReference),
  };
}
