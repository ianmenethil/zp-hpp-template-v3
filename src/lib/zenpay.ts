import { sha3_512 } from '@noble/hashes/sha3.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import * as z from 'zod';

/** Plugin mode 0, a one-off payment: the only mode this template uses. */
export const MAKE_PAYMENT = 0 as const;

/** The numeric `paymentStatus` of a callback (ZenPay hosted checkout, callback payload reference). */
export const PAYMENT_STATUS = { Pending: 0, Error: 1, Successful: 3, Failed: 4, Cancelled: 5, Suppressed: 6, InProgress: 7 } as const;

/** The SHA3-512 hash of a text, in lowercase hex (128 characters). Cloudflare's runtime has no SHA3, so this uses @noble/hashes. */
export const sha3512 = (value: string): string => bytesToHex(sha3_512(utf8ToBytes(value)));

/** The text as URL-safe base64 without padding. */
export const bytesToBase64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

/** A new payment ID: 16 random bytes as URL-safe base64. */
export const createMupid = (): string => bytesToBase64url(crypto.getRandomValues(new Uint8Array(16)));

/** The timestamp ZenPay expects: UTC, `yyyy-mm-ddThh:mm:ss`, no milliseconds and no `Z`. */
export const createTimestamp = (): string => new Date().toISOString().slice(0, 19);

/** Compares two hex texts in constant time with the Workers runtime's own compare, ignoring letter case. */
export function timingSafeEqualHex(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a.toLowerCase());
  const right = encoder.encode(b.toLowerCase());
  // timingSafeEqual throws on different lengths. Comparing a value with itself keeps the time the same before answering false.
  return left.byteLength === right.byteLength ? crypto.subtle.timingSafeEqual(left, right) : !crypto.subtle.timingSafeEqual(left, left);
}

/** Dollars as whole cents, the amount ZenPay hashes. Throws unless the amount has at most two decimals. */
export function amountToCents(amount: string | number): string {
  const text = String(amount).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text)) {
    throw new RangeError(`invalid amount "${text}", expected a non-negative number with at most 2 decimal places`);
  }
  const [dollars = '0', cents = ''] = text.split('.');
  return (BigInt(dollars) * 100n + BigInt(cents.padEnd(2, '0'))).toString();
}

interface Credentials {
  apiKey: string;
  username: string;
  password: string;
}

interface SignedPayment {
  paymentAmount: string | number;
  merchantUniquePaymentId: string;
}

/** What the fingerprint and the callback check both hash first: the merchant's credentials and the payment. */
type HashInput = Credentials & SignedPayment;

/** The first problem with the values a hash is built from, or `undefined` when they are fine. */
function hashInputProblem({ apiKey, username, password, merchantUniquePaymentId, paymentAmount }: HashInput): string | undefined {
  for (const [name, value] of Object.entries({ apiKey, username, password, merchantUniquePaymentId })) {
    if (value.length < 5) return `${name} must be at least 5 characters`;
  }
  if (!(Number(paymentAmount) > 0)) return 'paymentAmount must be greater than 0';
  return undefined;
}

/** The text ZenPay hashes for a one-off payment, with the closing field: the timestamp (fingerprint) or the payment reference (callback). */
const hashText = (input: HashInput, last: string): string =>
  [
    input.apiKey,
    input.username,
    input.password,
    MAKE_PAYMENT,
    amountToCents(input.paymentAmount),
    input.merchantUniquePaymentId,
    last,
  ].join('|');

/**
 * The fingerprint that proves to ZenPay that this server signed the payment: the SHA3-512 hash of
 * `apiKey|username|password|mode|amount in cents|merchantUniquePaymentId|timestamp`. Throws when an input is unusable.
 */
export function createFingerprint(input: HashInput & { timestamp: string }): string {
  const problem = hashInputProblem(input);
  if (problem !== undefined) throw new Error(`Could not create the fingerprint: ${problem}`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(input.timestamp)) {
    throw new Error('Could not create the fingerprint: timestamp must be in YYYY-MM-DDTHH:MM:SS format');
  }
  return sha3512(hashText(input, input.timestamp));
}

/** The answer of {@link verifyCallback}: valid with the fields the Worker reads, or the reason it is not. */
export type CallbackResult =
  { isValid: true; response: { paymentStatus: number | undefined; paymentReference: string } } | { isValid: false; message: string };

const digestSchema = z.looseObject({ validationCode: z.string() });

/** The shape of a mode 0 callback body: every field ZenPay documents has its type checked, and a field the schema does not know is kept. */
const responseSchema = z.looseObject({
  customerName: z.string().optional(),
  customerReference: z.string().optional(),
  merchantUniquePaymentId: z.string().optional(),
  merchantCode: z.string().optional(),
  additionalReference: z.string().optional(),
  accountOrCardNo: z.string().optional(),
  paymentAccount: z.string().optional(),
  paymentCard: z.string().optional(),
  cardCategory: z.string().optional(),
  baseAmount: z.number().optional(),
  customerFee: z.number().optional(),
  processorReference: z.string().optional(),
  processingDate: z.string().optional(),
  transactionSource: z.number().optional(),
  transactionSourceString: z.string().optional(),
  failureCode: z.string().optional(),
  failureReason: z.string().optional(),
  paymentReference: z.string(),
  paymentStatus: z.number().optional(),
  paymentStatusString: z.string().optional(),
  fundsToMerchant: z.number().optional(),
  settlementDate: z.string().optional(),
  isPaymentSettledToMerchant: z.boolean().optional(),
  processedAmount: z.number().optional(),
  token: z.string().optional(),
  cardInformationSaved: z.boolean().optional(),
  payToStatus: z.string().optional(),
  cardTypeValue: z.number().optional(),
  cardTypeString: z.string().optional(),
  subCardTypeString: z.string().optional(),
  sku1: z.string().optional(),
  sku2: z.string().optional(),
  additionalData: z.looseObject({ authCode: z.string().optional(), rrn: z.string().optional(), stan: z.string().optional() }).optional(),
});
const callbackSchema = z.looseObject({ response: responseSchema, validationCode: z.string() });

/**
 * Checks a callback body from ZenPay. The `validationCode` must be the SHA3-512 hash of
 * `apiKey|username|password|mode|amount in cents|merchantUniquePaymentId|paymentReference`. A body with no `validationCode` is refused,
 * not read as a failed payment.
 */
export function verifyCallback(body: unknown, context: Credentials & SignedPayment): CallbackResult {
  if (!digestSchema.safeParse(body).success) {
    return { isValid: false, message: 'callback body carries no validationCode - nothing to verify' };
  }
  const parsed = callbackSchema.safeParse(body);
  if (!parsed.success) return { isValid: false, message: 'malformed callback body' };
  const { validationCode, response } = parsed.data;

  const problem = hashInputProblem(context);
  if (problem !== undefined) return { isValid: false, message: problem };
  if (response.paymentReference.trim() === '') return { isValid: false, message: 'reference must not be empty' };
  if (!/^[0-9a-fA-F]{128}$/.test(validationCode)) {
    return { isValid: false, message: 'validationCode must be a 128-character hex string' };
  }
  let expected: string;
  try {
    expected = sha3512(hashText(context, response.paymentReference));
  } catch (error) {
    return { isValid: false, message: error instanceof Error ? error.message : 'invalid input' };
  }
  if (!timingSafeEqualHex(expected, validationCode)) {
    return { isValid: false, message: 'validationCode does not match the computed hash' };
  }
  return { isValid: true, response: { paymentStatus: response.paymentStatus, paymentReference: response.paymentReference } };
}
