import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import * as z from 'zod';
import { productIds, totalCents } from '../lib/catalogue';
import { createLaunch } from '../lib/launch';
import { allowedWebsite } from '../middleware/allowed-website';
import { botCheck } from '../middleware/bot-check';
import { rateLimit } from '../middleware/rate-limit';

// The browser sends what is in the cart, never an amount: the Worker prices it from the catalogue.
const checkoutSchema = z.object({
  turnstileToken: z.string(),
  items: z
    .array(
      z.object({
        id: z.string().refine((id) => productIds.has(id), 'Unknown product'),
        quantity: z.int().min(1).max(10),
      }),
    )
    .min(1)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'Each product can only appear once'),
  customer: z.object({
    name: z.string().trim().min(1).max(100),
    email: z.email().max(254),
    reference: z.string().trim().max(50).optional(),
  }),
});

const checkout = new Hono<{ Bindings: CloudflareBindings }>().use(...allowedWebsite('checkout')).post(
  '/',
  rateLimit('CHECKOUT_LIMITER', 'checkout'),
  // The hook only logs a fixed line, never the body (it holds the customer's details); zValidator still answers 400 with the issues.
  zValidator('json', checkoutSchema, (result) => {
    if (!result.success) console.warn('checkout refused: invalid body');
  }),
  botCheck,
  async (c) => {
    const { items, customer } = c.req.valid('json');
    const paymentAmount = totalCents(items) / 100;
    const launch = createLaunch(
      { paymentAmount, customer, workerUrl: c.req.url, checkoutUrl: c.env.ZENPAY_CHECKOUT_URL },
      {
        apiKey: c.env.ZENPAY_API_KEY,
        merchantCode: c.env.ZENPAY_MERCHANT_CODE,
        username: c.env.ZENPAY_USERNAME,
        password: c.env.ZENPAY_PASSWORD,
        callbackTokenSecret: c.env.CALLBACK_TOKEN_SECRET,
      },
    );
    await c.env.PAYMENTS.getByName(launch.merchantUniquePaymentId).create(
      { mupid: launch.merchantUniquePaymentId, amount: paymentAmount },
      Date.now(),
    );
    console.log(`checkout accepted: payment ${launch.merchantUniquePaymentId} amount ${paymentAmount}`);
    return c.json(launch);
  },
);

export default checkout;
