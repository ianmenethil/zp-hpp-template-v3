import { hmac } from '@noble/hashes/hmac.js';
import { sha3_512 } from '@noble/hashes/sha3.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import * as z from 'zod';
import { bytesToBase64url, MAKE_PAYMENT, timingSafeEqualHex } from './zenpay';

/** What the signed token carries: which payment it is for, and how much. `iat` and `exp` are set when the token is made. */
const payloadSchema = z.looseObject({
  mode: z.literal(MAKE_PAYMENT),
  merchantUniquePaymentId: z.string(),
  timestamp: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/, 'Format must be exactly yyyy-mm-ddThh:mm:ss'),
  paymentAmount: z.union([z.string(), z.number()]).optional(),
  iat: z.number().optional(),
  exp: z.number().optional(),
});

export type TokenPayload = z.infer<typeof payloadSchema>;

export type VerifiedToken = { ok: true; payload: TokenPayload } | { ok: false; reason: 'malformed' | 'bad-signature' | 'expired' };

const MIN_SECRET_BYTES = 32;
/** The signature is the first 16 bytes of the HMAC, as 32 hex characters, always the last 32 characters of the token. */
const SIGNATURE_LENGTH = 32;
/** Short names keep the token, and so the callback address, short. */
const WIRE_KEYS: Record<string, string> = { mode: 'm', merchantUniquePaymentId: 'u', timestamp: 't', paymentAmount: 'a' };
const FIELD_NAMES = Object.fromEntries(Object.entries(WIRE_KEYS).map(([name, short]) => [short, name]));

function keyBytes(secret: string): Uint8Array {
  const bytes = utf8ToBytes(secret);
  if (bytes.length < MIN_SECRET_BYTES) throw new RangeError(`secret must be at least ${MIN_SECRET_BYTES} bytes (got ${bytes.length})`);
  return bytes;
}

const sign = (body: string, key: Uint8Array): string => bytesToHex(hmac(sha3_512, key, utf8ToBytes(body))).slice(0, SIGNATURE_LENGTH);

function base64urlToBytes(value: string): Uint8Array {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  return Uint8Array.from(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4)), (char) => char.charCodeAt(0));
}

/**
 * Signs what the Worker must remember about a payment into the text of a token: the base64url of the payload, then the signature.
 * The shopper's browser and ZenPay only hand it back, so nothing in it can be changed.
 */
export function createCallbackToken(
  payload: Pick<TokenPayload, 'mode' | 'merchantUniquePaymentId' | 'timestamp' | 'paymentAmount'>,
  secret: string,
  { expiresInSeconds }: { expiresInSeconds?: number } = {},
): string {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) throw new TypeError(`Invalid callback token payload: ${parsed.error.issues[0]?.message ?? 'validation failed'}`);
  const key = keyBytes(secret);
  const iat = Math.floor(Date.now() / 1000);
  const claims = { ...parsed.data, iat, ...(expiresInSeconds === undefined ? {} : { exp: iat + expiresInSeconds }) };
  const wire = Object.fromEntries(Object.entries(claims).map(([name, value]) => [WIRE_KEYS[name] ?? name, value]));
  const body = bytesToBase64url(utf8ToBytes(JSON.stringify(wire)));
  return `${body}${sign(body, key)}`;
}

/** Checks the signature, the shape and the expiry of a token. */
export function verifyCallbackToken(token: string, secret: string): VerifiedToken {
  const key = keyBytes(secret);
  if (token.length <= SIGNATURE_LENGTH) return { ok: false, reason: 'malformed' };
  const body = token.slice(0, -SIGNATURE_LENGTH);
  if (!timingSafeEqualHex(token.slice(-SIGNATURE_LENGTH), sign(body, key))) return { ok: false, reason: 'bad-signature' };

  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(base64urlToBytes(body)));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  const named =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? Object.fromEntries(Object.entries(raw).map(([short, value]) => [FIELD_NAMES[short] ?? short, value]))
      : raw;
  const parsed = payloadSchema.safeParse(named);
  if (!parsed.success) return { ok: false, reason: 'malformed' };
  if (parsed.data.exp !== undefined && Math.floor(Date.now() / 1000) >= parsed.data.exp) return { ok: false, reason: 'expired' };
  return { ok: true, payload: parsed.data };
}
