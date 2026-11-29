import { zValidator } from '@hono/zod-validator';
import { verifyZpCallbackUrlToken } from '@zp-hcp/server';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import * as z from 'zod';
import { allowedWebsite } from '../middleware/allowed-website';
import { rateLimit } from '../middleware/rate-limit';
import type { PaymentRef } from '../payment';

// Only the safe fields of ZenPay's redirect: the rest of its query holds card and customer details.
const field = z.string().max(100).optional();
const returnSchema = z.object({
  reported: z.object({
    MerchantUniquePaymentId: field,
    PaymentReference: field,
    PaymentStatus: field,
    PaymentStatusString: field,
    BaseAmount: field,
  }),
});

const refuse = (reason: string) => console.warn(`payment refused: ${reason}`);

// The signed token travels in a header so it never lands in a URL or a log. It must be for the payment in the address.
const checkToken = createMiddleware<{ Bindings: CloudflareBindings; Variables: { payment: PaymentRef } }>(async (c, next) => {
  const t = c.req.header('X-Payment-Token');
  if (!t) {
    refuse('token missing');
    return c.body(null, 404);
  }
  const token = verifyZpCallbackUrlToken(t, c.env.CALLBACK_TOKEN_SECRET);
  if (!token.ok) {
    refuse(`token invalid (${token.reason})`);
    return c.body(null, 404);
  }
  const { merchantUniquePaymentId, paymentAmount } = token.payload;
  if (paymentAmount === undefined || merchantUniquePaymentId !== c.req.param('mupid')) {
    refuse('token is for another payment');
    return c.body(null, 404);
  }
  c.set('payment', { mupid: merchantUniquePaymentId, amount: Number(paymentAmount) });
  c.header('Cache-Control', 'no-store');
  return next();
});

// Mounted at /api/v1/checkout/:mupid. The status comes only from the Worker's own record (a verified callback or its ZenPay lookup);
// what the browser reports is stored beside it for comparison and never decides anything.
const checkoutStatus = new Hono<{ Bindings: CloudflareBindings; Variables: { payment: PaymentRef } }>()
  .use(...allowedWebsite('payment'), rateLimit('STATUS_LIMITER', 'payment'), checkToken)
  .get('/', async (c) => {
    const payment = c.get('payment');
    return c.json(await c.env.PAYMENTS.getByName(payment.mupid).poll(payment, Date.now()));
  })
  .patch(
    '/',
    zValidator('json', returnSchema, (result) => {
      if (!result.success) refuse('invalid body');
    }),
    async (c) => {
      const payment = c.get('payment');
      const { reported } = c.req.valid('json');
      if (reported.MerchantUniquePaymentId !== undefined && reported.MerchantUniquePaymentId !== payment.mupid) {
        refuse('reported payment ID does not match the token');
        return c.body(null, 400);
      }
      if (!(await c.env.PAYMENTS.getByName(payment.mupid).markReturned(payment, reported, Date.now()))) {
        refuse(`return of payment ${payment.mupid} is already recorded`);
        return c.body(null, 409);
      }
      console.log(
        `return recorded: payment ${payment.mupid} browser reported status ${reported.PaymentStatusString ?? reported.PaymentStatus ?? 'none'}`,
      );
      return c.body(null, 204);
    },
  );

export default checkoutStatus;
