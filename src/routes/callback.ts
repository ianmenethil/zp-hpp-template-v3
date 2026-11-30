import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import * as z from 'zod';
import { verifyCallbackToken } from '../lib/callback-token';
import { outcomeFromCallback } from '../lib/payment-status';
import { verifyCallback } from '../lib/zenpay';
import { rateLimit } from '../middleware/rate-limit';

const refuseToken = (reason: string) => console.warn(`callback refused: token missing or invalid (${reason})`);

const callback = new Hono<{ Bindings: CloudflareBindings }>().post(
  '/',
  rateLimit('CALLBACK_LIMITER', 'callback'),
  zValidator('query', z.object({ t: z.string() }), (result, c) => {
    if (result.success) return undefined;
    refuseToken('no t');
    return c.body(null, 404);
  }),
  async (c) => {
    const token = verifyCallbackToken(c.req.valid('query').t, c.env.CALLBACK_TOKEN_SECRET);
    if (!token.ok) {
      refuseToken(token.reason);
      return c.body(null, 404);
    }
    if (token.payload.paymentAmount === undefined) {
      refuseToken('no amount');
      return c.body(null, 404);
    }
    const { paymentAmount, merchantUniquePaymentId } = token.payload;
    const body: unknown = await c.req.json().catch(() => undefined);
    if (body === undefined) {
      console.warn(`callback refused: body is not JSON (payment ${merchantUniquePaymentId})`);
      return c.text('OK');
    }
    // verifyCallback checks the body's shape itself.
    const auth = { apiKey: c.env.ZENPAY_API_KEY, username: c.env.ZENPAY_USERNAME, password: c.env.ZENPAY_PASSWORD };
    const result = verifyCallback(body, { ...auth, paymentAmount, merchantUniquePaymentId });
    if (result.isValid) {
      const { paymentStatus, paymentReference } = result.response;
      console.log(`callback valid: payment ${merchantUniquePaymentId} status ${paymentStatus}`);
      await c.env.PAYMENTS.getByName(merchantUniquePaymentId).settle(
        { mupid: merchantUniquePaymentId, amount: Number(paymentAmount) },
        outcomeFromCallback(paymentStatus),
        paymentReference,
        Date.now(),
      );
    } else {
      console.warn(`callback refused: validationCode did not match payment ${merchantUniquePaymentId} (${result.message})`);
    }
    return c.text('OK');
  },
);

export default callback;
