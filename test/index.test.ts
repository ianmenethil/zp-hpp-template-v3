import { env, exports } from 'cloudflare:workers';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import products from '../public/products.json';
import { createCallbackToken, verifyCallbackToken } from '../src/lib/callback-token';
import { sha3512, verifyCallback } from '../src/lib/zenpay';
import type { PaymentView } from '../src/payment';

const shop = 'https://shop.example.com';
const callbackSecret = 'test-callback-token-secret-0123456789abcdef';
const credentials = { apiKey: 'test-api-key', username: 'test-username', password: 'test-password' };
const T0 = Date.UTC(2026, 10, 29, 1, 0, 0);
const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;

const customer = { name: 'Demo Customer', email: 'demo@example.com' };
const defaultItems = [
  { id: 'tote', quantity: 1 },
  { id: 'mug', quantity: 2 },
];
const checkoutBody = { turnstileToken: 'human', items: defaultItems, customer };
/** The total of a cart in dollars, worked out here from the catalogue the Worker also reads. */
const priceOf = (items: { id: string; quantity: number }[]) =>
  items.reduce((sum, { id, quantity }) => sum + (products.find((product) => product.id === id)?.priceCents ?? 0) * quantity, 0) / 100;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  exports.default.fetch(`https://worker.example.com${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) => send('POST', path, body, headers);
// Every request comes from its own visitor address unless a test names one, so the rate limits of one test never reach another.
let visitor = 0;
const checkout = (body: unknown = checkoutBody, headers: Record<string, string> = { Origin: shop }) =>
  post('/api/v1/checkout', body, { 'CF-Connecting-IP': `visitor-${++visitor}`, ...headers });

interface Launch {
  mupid: string;
  amount: number;
  t: string;
}

const launch = async (items = defaultItems): Promise<Launch> => {
  const response = await checkout({ ...checkoutBody, items });
  const body = await response.json<{ merchantUniquePaymentId: string; callbackUrl: string; paymentAmount: number }>();
  return { mupid: body.merchantUniquePaymentId, amount: body.paymentAmount, t: new URL(body.callbackUrl).searchParams.get('t') ?? '' };
};

const tokenFor = (merchantUniquePaymentId: string) =>
  createCallbackToken({ mode: 0, merchantUniquePaymentId, timestamp: '2026-11-09T01:02:03', paymentAmount: 150.53 }, callbackSecret, {
    expiresInSeconds: 3600,
  });

/** A callback body ZenPay would send. The hash carries the amount in cents. */
const callbackBody = ({ mupid, amount }: Launch, paymentStatus = 3, paymentReference = 'PR-1001') => ({
  validationCode: sha3512(
    [credentials.apiKey, credentials.username, credentials.password, '0', Math.round(amount * 100), mupid, paymentReference].join('|'),
  ),
  response: { merchantUniquePaymentId: mupid, paymentReference, paymentStatus },
});
const callback = (payment: Launch, body: unknown = callbackBody(payment)) => post(`/api/v1/callback?t=${payment.t}`, body);

const poll = (mupid: string, t: string, headers: Record<string, string> = {}) =>
  send('GET', `/api/v1/checkout/${mupid}`, undefined, { Origin: shop, 'X-Payment-Token': t, ...headers });
const returned = (mupid: string, t: string, reported: unknown, headers: Record<string, string> = {}) =>
  send('PATCH', `/api/v1/checkout/${mupid}`, { reported }, { Origin: shop, 'X-Payment-Token': t, ...headers });
const statusOf = async (payment: Launch) => (await poll(payment.mupid, payment.t)).json<PaymentView>();

// What the stand-in for ZenPay's REST API answers, and what it was asked.
let zenpay: { status: number; body?: unknown } = { status: 404 };
let zenpayCalls: { url: string; headers: Headers }[] = [];

beforeEach(() => {
  zenpay = { status: 404 };
  zenpayCalls = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    // The answers are built inside the call: a Response made outside could not be read by the request handler.
    if (url.startsWith(env.ZENPAY_API_URL)) {
      zenpayCalls.push({ url, headers: new Headers(init?.headers) });
      return Promise.resolve(
        zenpay.body === undefined ? new Response(null, { status: zenpay.status }) : Response.json(zenpay.body, { status: zenpay.status }),
      );
    }
    // Stands in for Turnstile's siteverify: only the token "bot" fails.
    const token = (init?.body as URLSearchParams).get('response');
    return Promise.resolve(Response.json({ success: token !== 'bot' }));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The `content` of the page's turnstile-site-key meta tag. */
const siteKeyIn = (html: string) => /<meta name="turnstile-site-key" content="([^"]*)"/.exec(html)?.[1];

/** Changes settings the Worker reads for the length of `run`, then puts them back. */
const withEnv = async (patch: Record<string, string>, run: () => Promise<void>) => {
  const settings = env as unknown as Record<string, string>;
  const before = Object.fromEntries(Object.keys(patch).map((name) => [name, settings[name]]));
  Object.assign(settings, patch);
  try {
    await run();
  } finally {
    Object.assign(settings, before);
  }
};

/** Moves the clock the Worker reads (`Date.now()`) without waiting. */
const setClock = (time: number) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(time);
};

describe('POST /api/v1/checkout', () => {
  test('answers 200 with the whole launch for the plugin and logs it without customer details', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const response = await checkout({
      ...checkoutBody,
      customer: { name: 'Pat Shopper', email: 'pat@example.com', reference: 'ORDER-77' },
    });
    const launched = await response.json<Record<string, unknown>>();
    expect(response.status).toBe(200);
    const { timestamp, fingerprint, callbackUrl, merchantUniquePaymentId, ...fixed } = launched;
    const mupid = String(merchantUniquePaymentId);
    expect(String(timestamp)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
    expect(String(fingerprint)).toMatch(/^[0-9a-f]{128}$/);
    expect(String(callbackUrl)).toContain('https://worker.example.com/api/v1/callback?t=');
    expect(mupid).not.toBe('');
    expect(fixed).toEqual({
      url: env.ZENPAY_CHECKOUT_URL,
      apiKey: 'test-api-key',
      merchantCode: 'test-merchant-code',
      mode: 0,
      paymentAmount: priceOf(defaultItems),
      redirectUrl: 'https://worker.example.com/result',
      customerName: 'Pat Shopper',
      customerEmail: 'pat@example.com',
      customerReference: 'ORDER-77',
      allowBankAcOneOffPayment: false,
      allowPayIdOneOffPayment: false,
      allowApplePayOneOffPayment: true,
      allowUnionPayOneOffPayment: true,
      allowAliPayPlusOneOffPayment: true,
      allowCardOneOffPayment: true,
      allowCardTokenisePayment: false,
      allowWeChatOneOffPayment: true,
      allowGooglePayOneOffPayment: true,
    });
    expect(logged).toHaveBeenCalledWith(`checkout accepted: payment ${mupid} amount ${priceOf(defaultItems)}`);
  });

  test('uses the payment ID as the customer reference when none is given or it is empty', async () => {
    const without = await (await checkout()).json<{ merchantUniquePaymentId: string; customerReference: string }>();
    expect(without.customerReference).toBe(without.merchantUniquePaymentId);
    const empty = await (
      await checkout({ ...checkoutBody, customer: { ...customer, reference: '  ' } })
    ).json<{
      merchantUniquePaymentId: string;
      customerReference: string;
    }>();
    expect(empty.customerReference).toBe(empty.merchantUniquePaymentId);
  });

  test('keeps the username, the password and the callback secret in the Worker', async () => {
    const text = await (await checkout()).text();
    for (const secret of ['test-username', 'test-password', callbackSecret, 'test-turnstile-secret']) expect(text).not.toContain(secret);
  });

  test('prices the cart from the catalogue, in the token and the record too, and ignores an amount the browser sends', async () => {
    const items = [
      { id: 'tote', quantity: 1 },
      { id: 'notebook', quantity: 3 },
    ];
    const response = await checkout({ ...checkoutBody, items, paymentAmount: 0.01 });
    const body = await response.json<{ paymentAmount: number; merchantUniquePaymentId: string; callbackUrl: string }>();
    const catalogueTotal = priceOf(items);
    expect(catalogueTotal).toBeGreaterThan(0);
    expect(body.paymentAmount).toBe(catalogueTotal);
    const token = verifyCallbackToken(new URL(body.callbackUrl).searchParams.get('t') ?? '', callbackSecret);
    expect(token.ok && token.payload).toMatchObject({
      mode: 0,
      merchantUniquePaymentId: body.merchantUniquePaymentId,
      paymentAmount: catalogueTotal,
    });
    const payment = {
      mupid: body.merchantUniquePaymentId,
      amount: body.paymentAmount,
      t: new URL(body.callbackUrl).searchParams.get('t') ?? '',
    };
    expect(await statusOf(payment)).toMatchObject({ status: 'pending', amount: catalogueTotal });
  });

  test('builds the callback and redirect addresses on the host the request arrived on, with a token that lasts 7 days', async () => {
    setClock(T0);
    const response = await exports.default.fetch('https://hpp-demo.zenithpayments.support/api/v1/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: shop },
      body: JSON.stringify(checkoutBody),
    });
    const { callbackUrl, redirectUrl } = await response.json<{ callbackUrl: string; redirectUrl: string }>();
    expect(callbackUrl.startsWith('https://hpp-demo.zenithpayments.support/api/v1/callback?t=')).toBe(true);
    expect(redirectUrl).toBe('https://hpp-demo.zenithpayments.support/result');
    const t = new URL(callbackUrl).searchParams.get('t') ?? '';
    expect(verifyCallbackToken(t, callbackSecret).ok).toBe(true);
    setClock(T0 + 7 * DAY - SECOND);
    expect(verifyCallbackToken(t, callbackSecret).ok).toBe(true);
    setClock(T0 + 7 * DAY + SECOND);
    expect(verifyCallbackToken(t, callbackSecret)).toEqual({ ok: false, reason: 'expired' });
  });

  test('records the payment as pending with the catalogue total', async () => {
    const payment = await launch();
    expect(await statusOf(payment)).toMatchObject({
      status: 'pending',
      source: null,
      paymentReference: null,
      amount: priceOf(defaultItems),
    });
  });

  test('never logs or stores the customer name, email or reference', async () => {
    const consoles = [
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
      vi.spyOn(console, 'info').mockImplementation(() => undefined),
    ];
    const secret = { name: 'Zed Unloggable', email: 'unloggable@example.com', reference: 'REF-UNLOGGABLE' };
    const accepted = await checkout({ ...checkoutBody, customer: secret });
    const { merchantUniquePaymentId } = await accepted.json<{ merchantUniquePaymentId: string }>();
    await checkout({ ...checkoutBody, customer: { ...secret, email: 'not an email' } });
    const stored = await runInDurableObject(env.PAYMENTS.getByName(merchantUniquePaymentId), (_instance, state) =>
      state.storage.get('record'),
    );
    const everything = JSON.stringify([...consoles.flatMap((spy) => spy.mock.calls), stored]);
    expect(stored).toBeDefined();
    for (const value of Object.values(secret)) expect(everything).not.toContain(value);
  });

  describe('refuses with 400 and logs a fixed line', () => {
    const bad: [string, unknown][] = [
      ['an unknown product id', { ...checkoutBody, items: [{ id: 'nope', quantity: 1 }] }],
      ['no items', { ...checkoutBody, items: [] }],
      ['no items field', { turnstileToken: 'human', customer }],
      [
        'the same product twice',
        {
          ...checkoutBody,
          items: [
            { id: 'tote', quantity: 1 },
            { id: 'tote', quantity: 2 },
          ],
        },
      ],
      ['a quantity of 0', { ...checkoutBody, items: [{ id: 'tote', quantity: 0 }] }],
      ['a quantity of 11', { ...checkoutBody, items: [{ id: 'tote', quantity: 11 }] }],
      ['a quantity that is not a whole number', { ...checkoutBody, items: [{ id: 'tote', quantity: 1.5 }] }],
      ['a quantity that is text', { ...checkoutBody, items: [{ id: 'tote', quantity: '2' }] }],
      ['no customer', { turnstileToken: 'human', items: defaultItems }],
      ['an empty name', { ...checkoutBody, customer: { ...customer, name: '   ' } }],
      ['a name over 100 characters', { ...checkoutBody, customer: { ...customer, name: 'n'.repeat(101) } }],
      ['an email that is not valid', { ...checkoutBody, customer: { ...customer, email: 'not an email' } }],
      ['an email over 254 characters', { ...checkoutBody, customer: { ...customer, email: `${'a'.repeat(250)}@example.com` } }],
      ['a reference over 50 characters', { ...checkoutBody, customer: { ...customer, reference: 'r'.repeat(51) } }],
    ];
    test.each(bad)('%s', async (_name, body) => {
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect((await checkout(body)).status).toBe(400);
      expect(warned).toHaveBeenCalledWith('checkout refused: invalid body');
    });
  });

  test('accepts a name of 100 characters, a reference of 50 and a quantity of 10', async () => {
    const response = await checkout({
      ...checkoutBody,
      items: [{ id: 'mug', quantity: 10 }],
      customer: { name: 'n'.repeat(100), email: 'a@example.com', reference: 'r'.repeat(50) },
    });
    expect(response.status).toBe(200);
    expect((await response.json<{ paymentAmount: number }>()).paymentAmount).toBe(priceOf([{ id: 'mug', quantity: 10 }]));
  });

  test('answers 403 when the bot check fails and logs the error codes', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(Response.json({ success: false, 'error-codes': ['invalid-input-response'] })),
    );
    expect((await checkout({ ...checkoutBody, turnstileToken: 'bot' })).status).toBe(403);
    expect(warned).toHaveBeenCalledWith('checkout refused: bot check failed invalid-input-response');
  });
});

describe('allowed website', () => {
  test('puts the CORS header on a good checkout', async () => {
    expect((await checkout()).headers.get('access-control-allow-origin')).toBe(shop);
  });

  test('refuses another website without a CORS header and logs it', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const response = await checkout(checkoutBody, { Origin: 'https://evil.example.com' });
    expect(response.status).toBe(403);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(warned).toHaveBeenCalledWith('checkout refused: origin https://evil.example.com not allowed');
  });

  test('refuses a request with no Origin', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect((await checkout(checkoutBody, {})).status).toBe(403);
    expect(warned).toHaveBeenCalledWith('checkout refused: origin none not allowed');
  });

  test('refuses the status and return routes for another website', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const payment = await launch();
    const other = { Origin: 'https://evil.example.com' };
    expect((await poll(payment.mupid, payment.t, other)).status).toBe(403);
    expect((await returned(payment.mupid, payment.t, {}, other)).status).toBe(403);
    expect(warned).toHaveBeenCalledWith('payment refused: origin https://evil.example.com not allowed');
  });

  // A real browser sends no Origin on a same-origin GET, only Sec-Fetch-Site.
  const browserGet = (host: string, payment: Launch, site: string) =>
    exports.default.fetch(`${host}/api/v1/checkout/${payment.mupid}`, {
      headers: { 'X-Payment-Token': payment.t, 'Sec-Fetch-Site': site, 'CF-Connecting-IP': `visitor-${++visitor}` },
    });

  test("lets the status through for a same-origin GET from the Worker's own page, which carries no Origin", async () => {
    const payment = await launch();
    const response = await browserGet(shop, payment, 'same-origin');
    expect(response.status).toBe(200);
    expect((await response.json<PaymentView>()).status).toBe('pending');
  });

  test('refuses a GET with no Origin that is cross-site, or same-origin on a Worker that is not the allowed website', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const payment = await launch();
    expect((await browserGet(shop, payment, 'cross-site')).status).toBe(403);
    expect((await browserGet('https://worker.example.com', payment, 'same-origin')).status).toBe(403);
    expect(warned).toHaveBeenCalledWith('payment refused: origin none not allowed');
  });

  describe("with ALLOWED_ORIGIN empty, only the Worker's own origin is allowed", () => {
    const own = 'https://worker.example.com';

    test("lets the Worker's own origin call checkout, with the CORS header, and refuses another website", async () => {
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await withEnv({ ALLOWED_ORIGIN: '' }, async () => {
        const ok = await checkout(checkoutBody, { Origin: own });
        expect(ok.status).toBe(200);
        expect(ok.headers.get('access-control-allow-origin')).toBe(own);
        const other = await checkout(checkoutBody, { Origin: shop });
        expect(other.status).toBe(403);
        expect(other.headers.get('access-control-allow-origin')).toBeNull();
      });
      expect(warned).toHaveBeenCalledWith(`checkout refused: origin ${shop} not allowed`);
    });

    test('refuses a request with no Origin and no same-origin mark', async () => {
      await withEnv({ ALLOWED_ORIGIN: '' }, async () => {
        expect((await checkout(checkoutBody, {})).status).toBe(403);
      });
    });

    test('lets a same-origin GET with no Origin through and refuses a cross-site one', async () => {
      const payment = await launch();
      await withEnv({ ALLOWED_ORIGIN: '' }, async () => {
        expect((await browserGet(own, payment, 'same-origin')).status).toBe(200);
        expect((await browserGet(own, payment, 'cross-site')).status).toBe(403);
      });
    });

    test("answers the preflight naming the Worker's own origin", async () => {
      await withEnv({ ALLOWED_ORIGIN: '' }, async () => {
        const response = await exports.default.fetch(`${own}/api/v1/checkout`, {
          method: 'OPTIONS',
          headers: { Origin: own, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'Content-Type' },
        });
        expect(response.status).toBe(204);
        expect(response.headers.get('access-control-allow-origin')).toBe(own);
      });
    });
  });

  test('answers the preflight naming the allowed website', async () => {
    const response = await exports.default.fetch('https://worker.example.com/api/v1/checkout', {
      method: 'OPTIONS',
      headers: { Origin: shop, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'Content-Type' },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe(shop);
  });
});

describe('static files and no sign-in', () => {
  // The files are served by Cloudflare's asset server, not by the Worker's routes, so they are fetched through the ASSETS binding.
  const page = (path: string) => env.ASSETS.fetch(`https://worker.example.com${path}`);
  const files = [
    '/',
    '/result',
    '/css/styles.css',
    '/js/theme.js',
    '/js/checkout.js',
    '/js/result.js',
    '/assets/logo.png',
    '/assets/logo-light.png',
  ];

  test('serves the pages and the files they load without any sign-in', async () => {
    for (const path of files) {
      const response = await page(path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get('www-authenticate'), path).toBeNull();
    }
  });

  test('serves / through the Worker with the configured Turnstile site key in the meta tag', async () => {
    const response = await exports.default.fetch('https://worker.example.com/');
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(env.TURNSTILE_SITE_KEY).toBe('1x00000000000000000000AA');
    expect(siteKeyIn(html)).toBe(env.TURNSTILE_SITE_KEY);
    expect(html).toContain('Marlowe Street Goods');
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('cross-origin-opener-policy')).toBeNull();
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('writes another site key into the page when the setting changes', async () => {
    await withEnv({ TURNSTILE_SITE_KEY: '0xCUSTOMSITEKEY' }, async () => {
      const html = await (await exports.default.fetch('https://worker.example.com/')).text();
      expect(siteKeyIn(html)).toBe('0xCUSTOMSITEKEY');
    });
  });

  test('has no site key in the files Cloudflare serves, only an empty meta tag, and the script reads the meta tag', async () => {
    expect(siteKeyIn(await (await page('/')).text())).toBe('');
    for (const path of ['/', '/result', '/js/checkout.js', '/js/result.js', '/js/turnstile.js']) {
      const text = await (await page(path)).text();
      expect(text, path).not.toMatch(/\b[01]x[0-9A-Za-z]{20,}/);
    }
    expect(await (await page('/js/turnstile.js')).text()).toContain('meta[name="turnstile-site-key"]');
  });

  test('serves every other page and file from the asset server, not the Worker', async () => {
    for (const path of ['/result', '/css/styles.css', '/js/turnstile.js', '/products.json']) {
      const response = await exports.default.fetch(`https://worker.example.com${path}`);
      // The Worker has no route for these; Cloudflare answers them before the Worker runs (the test calls the Worker directly).
      expect(response.status, path).toBe(404);
    }
    for (const path of ['/result', '/css/styles.css', '/js/turnstile.js', '/products.json'])
      expect((await page(path)).status, path).toBe(200);
  });

  test('serves the shop with the customer fields and the badges in order', async () => {
    const html = await (await page('/')).text();
    expect(html).toContain('Marlowe Street Goods');
    for (const id of ['customerName', 'customerReference', 'customerEmail']) expect(html).toContain(`id="${id}"`);
    expect(html).toContain('Payments by ZenPay');
    expect(html).not.toContain('Sandbox shop');
  });

  test('serves the result page at /result', async () => {
    expect(await (await page('/result')).text()).toContain('Payment result');
  });

  test('shows the B2BPay badge before the Sandbox badge on both pages', async () => {
    for (const path of ['/', '/result']) {
      const html = await (await page(path)).text();
      expect(html.indexOf('>B2BPay<'), path).toBeGreaterThan(-1);
      expect(html.indexOf('>B2BPay<'), path).toBeLessThan(html.indexOf('>Sandbox<'));
    }
  });

  test('serves the catalogue the Worker prices from', async () => {
    const response = await page('/products.json');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(products);
  });

  test('needs no sign-in on the API routes either', async () => {
    expect((await checkout()).status).toBe(200);
    expect((await poll('any', 'junk')).status).toBe(404);
    expect((await post('/api/v1/callback?t=junk', {})).status).toBe(404);
  });

  test('points at the B2BPay sandbox', () => {
    expect(env.ZENPAY_CHECKOUT_URL).toBe('https://pay.sandbox.b2bpay.com.au/Online/v5');
    expect(env.ZENPAY_API_URL).toBe('https://api.sandbox.b2bpay.com.au');
  });
});

describe('payment status', () => {
  test('callback first, then the shopper returns: paid from the callback, the browser report kept for comparison', async () => {
    const payment = await launch();
    expect((await callback(payment)).status).toBe(200);
    expect(await statusOf(payment)).toMatchObject({ status: 'paid', source: 'callback', paymentReference: 'PR-1001' });

    const reported = { MerchantUniquePaymentId: payment.mupid, PaymentStatusString: 'Failed', PaymentStatus: '4', BaseAmount: '150.53' };
    expect((await returned(payment.mupid, payment.t, reported)).status).toBe(204);
    expect(await statusOf(payment)).toMatchObject({ status: 'paid', source: 'callback', reported });
  });

  test('the shopper returns first, then the callback: pending until the callback, then paid', async () => {
    const payment = await launch();
    expect((await returned(payment.mupid, payment.t, { PaymentStatusString: 'Successful' })).status).toBe(204);
    expect(await statusOf(payment)).toMatchObject({ status: 'pending', source: null });
    expect((await callback(payment)).status).toBe(200);
    expect(await statusOf(payment)).toMatchObject({ status: 'paid', source: 'callback' });
  });

  test('records a failed callback as failed', async () => {
    const payment = await launch();
    await callback(payment, callbackBody(payment, 4, 'PR-FAIL'));
    expect(await statusOf(payment)).toMatchObject({ status: 'failed', source: 'callback', paymentReference: 'PR-FAIL' });
  });

  test('a pending callback changes nothing', async () => {
    const payment = await launch();
    await callback(payment, callbackBody(payment, 7));
    expect((await statusOf(payment)).status).toBe('pending');
  });

  test('a repeat callback is accepted and does not change a final status', async () => {
    const payment = await launch();
    await callback(payment);
    const repeat = await callback(payment, callbackBody(payment, 4, 'PR-OTHER'));
    expect(repeat.status).toBe(200);
    expect(await repeat.text()).toBe('OK');
    expect(await statusOf(payment)).toMatchObject({ status: 'paid', paymentReference: 'PR-1001' });
  });

  test('a callback whose validationCode does not match records nothing', async () => {
    const payment = await launch();
    const body = { ...callbackBody(payment), validationCode: 'wrong' };
    expect((await callback(payment, body)).status).toBe(200);
    expect((await statusOf(payment)).status).toBe('pending');
  });

  test('the browser report never decides the status', async () => {
    const payment = await launch();
    await returned(payment.mupid, payment.t, { PaymentStatusString: 'Successful', PaymentStatus: '3', BaseAmount: String(payment.amount) });
    expect(await statusOf(payment)).toMatchObject({ status: 'pending', reported: { PaymentStatusString: 'Successful' } });
  });

  test('looks the payment up once, 15 seconds after the shopper returned, and accepts it when the amount matches', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    setClock(T0);
    const payment = await launch();
    await returned(payment.mupid, payment.t, {});
    zenpay = {
      status: 200,
      body: { paymentStatus: 'Successful', baseAmount: payment.amount, paymentReference: '247439', merchantUniquePaymentId: payment.mupid },
    };

    setClock(T0 + 14 * SECOND);
    expect((await statusOf(payment)).status).toBe('pending');
    expect(zenpayCalls).toHaveLength(0);

    setClock(T0 + 15 * SECOND);
    expect(await statusOf(payment)).toMatchObject({ status: 'paid', source: 'lookup', paymentReference: '247439' });
    expect(zenpayCalls).toHaveLength(1);
    expect(zenpayCalls[0]?.url).toBe(`${env.ZENPAY_API_URL}/v2/payments/uniqueId/${payment.mupid}`);
    expect(zenpayCalls[0]?.headers.get('api-key')).toBe('test-api-key');
    expect(zenpayCalls[0]?.headers.get('authorization')).toBe(`Basic ${btoa('test-username:test-password')}`);
    expect(logged).toHaveBeenCalledWith(`lookup used: payment ${payment.mupid} status Successful`);

    setClock(T0 + 17 * SECOND);
    expect((await statusOf(payment)).status).toBe('paid');
    expect(zenpayCalls).toHaveLength(1);
  });

  test('a lookup with another amount keeps the payment pending', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    setClock(T0);
    const payment = await launch();
    await returned(payment.mupid, payment.t, {});
    zenpay = {
      status: 200,
      body: { paymentStatus: 'Successful', baseAmount: 1, paymentReference: '1', merchantUniquePaymentId: payment.mupid },
    };
    setClock(T0 + 20 * SECOND);
    expect((await statusOf(payment)).status).toBe('pending');
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('lookup refused'));
  });

  test('a lookup answer that is still in progress keeps the payment pending', async () => {
    setClock(T0);
    const payment = await launch();
    await returned(payment.mupid, payment.t, {});
    zenpay = { status: 200, body: { paymentStatus: 'InProgress', baseAmount: String(payment.amount) } };
    setClock(T0 + 20 * SECOND);
    expect((await statusOf(payment)).status).toBe('pending');
  });

  test('a lookup can find a failed payment', async () => {
    setClock(T0);
    const payment = await launch();
    await returned(payment.mupid, payment.t, {});
    zenpay = { status: 200, body: { paymentStatus: 'Failed', baseAmount: payment.amount, paymentReference: 99 } };
    setClock(T0 + 20 * SECOND);
    expect(await statusOf(payment)).toMatchObject({ status: 'failed', source: 'lookup', paymentReference: '99' });
  });

  test('is unconfirmed after 60 seconds, the lookup having run once, and a late callback still sets it', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    setClock(T0);
    const payment = await launch();
    await returned(payment.mupid, payment.t, {});

    setClock(T0 + 30 * SECOND);
    expect((await statusOf(payment)).status).toBe('pending');
    setClock(T0 + 59 * SECOND);
    expect((await statusOf(payment)).status).toBe('pending');
    setClock(T0 + 60 * SECOND);
    expect((await statusOf(payment)).status).toBe('unconfirmed');
    setClock(T0 + 90 * SECOND);
    expect((await statusOf(payment)).status).toBe('unconfirmed');
    expect(zenpayCalls).toHaveLength(1);
    expect(logged).toHaveBeenCalledWith('lookup found nothing');

    await callback(payment);
    expect(await statusOf(payment)).toMatchObject({ status: 'paid', source: 'callback' });
  });

  test('asking before the shopper returned starts the clock', async () => {
    setClock(T0);
    const payment = await launch();
    expect((await statusOf(payment)).status).toBe('pending');
    setClock(T0 + 61 * SECOND);
    expect((await statusOf(payment)).status).toBe('unconfirmed');
  });
});

describe('/api/v1/checkout/:mupid', () => {
  test('refuses a missing, junk or foreign token with 404 and logs it', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const payment = await launch();
    const other = await launch();
    expect((await send('GET', `/api/v1/checkout/${payment.mupid}`, undefined, { Origin: shop })).status).toBe(404);
    expect(warned).toHaveBeenCalledWith('payment refused: token missing');
    expect((await poll(payment.mupid, 'junk')).status).toBe(404);
    expect(warned).toHaveBeenCalledWith('payment refused: token invalid (malformed)');
    expect((await poll(payment.mupid, other.t)).status).toBe(404);
    expect((await returned(payment.mupid, other.t, {})).status).toBe(404);
    expect(warned).toHaveBeenCalledWith('payment refused: token is for another payment');
  });

  test('refuses an expired token with 404, here and at the callback', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    setClock(T0);
    const payment = await launch();
    setClock(T0 + 7 * DAY + SECOND);
    expect((await poll(payment.mupid, payment.t)).status).toBe(404);
    expect(warned).toHaveBeenCalledWith('payment refused: token invalid (expired)');
    expect((await callback(payment)).status).toBe(404);
    expect(warned).toHaveBeenCalledWith('callback refused: token missing or invalid (expired)');
  });

  test('refuses a token that carries no amount', async () => {
    const mupid = 'mupidNoAmountTestPayment';
    const token = createCallbackToken({ mode: 0, merchantUniquePaymentId: mupid, timestamp: '2026-11-09T01:02:03' }, callbackSecret);
    expect((await poll(mupid, token)).status).toBe(404);
  });

  test('takes the browser report once: the first is kept, a later one answers 409 and changes nothing', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const payment = await launch();
    expect((await returned(payment.mupid, payment.t, { PaymentReference: 'FIRST', PaymentStatusString: 'Successful' })).status).toBe(204);
    expect((await returned(payment.mupid, payment.t, { PaymentReference: 'SECOND' })).status).toBe(409);
    expect(warned).toHaveBeenCalledWith(`payment refused: return of payment ${payment.mupid} is already recorded`);
    expect((await statusOf(payment)).reported).toEqual({ PaymentReference: 'FIRST', PaymentStatusString: 'Successful' });
  });

  test('refuses a report for another payment ID with 400 and does not use up the one report', async () => {
    const payment = await launch();
    expect((await returned(payment.mupid, payment.t, { MerchantUniquePaymentId: 'someoneElse' })).status).toBe(400);
    expect((await returned(payment.mupid, payment.t, { MerchantUniquePaymentId: payment.mupid })).status).toBe(204);
  });

  test('refuses a report that is not strings or is too long with 400', async () => {
    const payment = await launch();
    expect((await returned(payment.mupid, payment.t, { BaseAmount: 150.53 })).status).toBe(400);
    expect((await returned(payment.mupid, payment.t, { PaymentReference: 'x'.repeat(101) })).status).toBe(400);
    expect(
      (await send('PATCH', `/api/v1/checkout/${payment.mupid}`, { nope: true }, { Origin: shop, 'X-Payment-Token': payment.t })).status,
    ).toBe(400);
  });

  test('drops the fields it was not asked to keep', async () => {
    const payment = await launch();
    await returned(payment.mupid, payment.t, { PaymentStatusString: 'Successful', CardNumber: '4111111111111111', CustomerEmail: 'a@b.c' });
    expect((await statusOf(payment)).reported).toEqual({ PaymentStatusString: 'Successful' });
  });

  test('does not log the token', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const payment = await launch();
    await returned(payment.mupid, payment.t, { PaymentStatusString: 'Successful' });
    await poll(payment.mupid, payment.t);
    await callback(payment);
    for (const call of [...logged.mock.calls, ...warned.mock.calls]) expect(JSON.stringify(call)).not.toContain(payment.t);
  });

  test('rate limits GET and PATCH to 60 a minute for one visitor and logs it', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const visitorIp = { 'CF-Connecting-IP': '203.0.113.50' };
    const statuses: number[] = [];
    for (let i = 0; i < 64; i++) statuses.push((await poll('any', 'junk', visitorIp)).status);
    expect(statuses[0]).toBe(404);
    expect(statuses).toContain(429);
    expect((await returned('any', 'junk', {}, visitorIp)).status).toBe(429);
    expect(warned).toHaveBeenCalledWith('payment refused: rate limit');
  });
});

describe('payment record', () => {
  test('is deleted by an alarm 7 days after it was created', async () => {
    setClock(T0);
    const payment = await launch();
    const stub = env.PAYMENTS.getByName(payment.mupid);
    // `storage.sql` only exists on a SQLite-backed Durable Object, so this shows `exports` gave the class SQLite storage.
    expect(await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec('SELECT 1 AS one').toArray())).toEqual([{ one: 1 }]);
    expect(await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm())).toBe(T0 + 7 * DAY);
    expect(await runInDurableObject(stub, (_instance, state) => state.storage.get('record'))).toMatchObject({
      amount: priceOf(defaultItems),
      status: 'pending',
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await runInDurableObject(stub, (_instance, state) => state.storage.get('record'))).toBeUndefined();
  });
});

describe('POST /api/v1/callback', () => {
  const merchantUniquePaymentId = 'mupidMode0TestPaymentA';
  const payment = { mode: 0, merchantUniquePaymentId, timestamp: '2026-11-09T01:02:03' } as const;

  test('answers 404 without t', async () => {
    expect((await post('/api/v1/callback', {})).status).toBe(404);
  });

  test('answers 404 for a junk t and logs it', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect((await post('/api/v1/callback?t=junk', {})).status).toBe(404);
    expect(warned).toHaveBeenCalledWith('callback refused: token missing or invalid (malformed)');
  });

  test('answers 404 for a token without an amount', async () => {
    expect((await post(`/api/v1/callback?t=${createCallbackToken(payment, callbackSecret)}`, {})).status).toBe(404);
  });

  test('answers 200 OK for a good token and a valid validationCode', async () => {
    const paymentReference = 'PR-1001';
    // The hash carries the amount in cents.
    const validationCode = sha3512(
      ['test-api-key', 'test-username', 'test-password', '0', '15053', merchantUniquePaymentId, paymentReference].join('|'),
    );
    const body = { validationCode, response: { merchantUniquePaymentId, paymentReference, paymentStatus: 3 } };
    expect(verifyCallback(body, { ...credentials, paymentAmount: 150.53, merchantUniquePaymentId }).isValid).toBe(true);

    const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const response = await post(`/api/v1/callback?t=${tokenFor(merchantUniquePaymentId)}`, body);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('OK');
    expect(logged).toHaveBeenCalledWith(`callback valid: payment ${merchantUniquePaymentId} status 3`);
  });

  test('warns and does not log valid for a validationCode that does not match', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const body = { validationCode: 'wrong', response: { merchantUniquePaymentId, paymentReference: 'PR-1001', paymentStatus: 3 } };
    const response = await post(`/api/v1/callback?t=${tokenFor(merchantUniquePaymentId)}`, body);
    expect(response.status).toBe(200);
    expect(logged).not.toHaveBeenCalledWith(expect.stringContaining('callback valid'));
    expect(warned).toHaveBeenCalledWith(
      expect.stringContaining(`callback refused: validationCode did not match payment ${merchantUniquePaymentId}`),
    );
  });

  test('answers 404 for a token of a mode other than a one-off payment and logs it', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const token = createCallbackToken({ ...payment, mode: 1, paymentAmount: 150.53 }, callbackSecret);
    expect((await post(`/api/v1/callback?t=${token}`, {})).status).toBe(404);
    expect(warned).toHaveBeenCalledWith('callback refused: token missing or invalid (not a one-off payment)');
  });

  test('rate limits to 60 a minute for one payment, whichever address sends, answers 429 and logs it', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const token = tokenFor('mupidRateLimitedPayment');
    const statuses: number[] = [];
    for (let i = 0; i < 64; i++)
      statuses.push((await post(`/api/v1/callback?t=${token}`, {}, { 'CF-Connecting-IP': `sender-${i}` })).status);
    expect(statuses[0]).toBe(200);
    expect(statuses).toContain(429);
    expect(warned).toHaveBeenCalledWith('callback refused: rate limit');
  });

  test('does not rate limit one sender across payments: every callback comes from ZenPay', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const zenpay = { 'CF-Connecting-IP': '203.0.113.60' };
    const statuses: number[] = [];
    for (let i = 0; i < 64; i++) statuses.push((await post(`/api/v1/callback?t=${tokenFor(`mupidOfBusyShop${i}`)}`, {}, zenpay)).status);
    expect(new Set(statuses)).toEqual(new Set([200]));
    expect(warned).not.toHaveBeenCalledWith('callback refused: rate limit');
  });

  test('answers 200 OK and warns for a body that is not JSON', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const response = await exports.default.fetch(`https://worker.example.com/api/v1/callback?t=${tokenFor(merchantUniquePaymentId)}`, {
      method: 'POST',
      body: 'not json',
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('OK');
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('callback refused: body is not JSON'));
  });
});

describe('app middleware', () => {
  test('rate limits checkout to 10 a minute for one visitor and logs it', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await checkout(checkoutBody, { Origin: shop, 'CF-Connecting-IP': '203.0.113.7' })).status);
    expect(statuses[0]).toBe(200);
    expect(statuses).toContain(429);
    expect(warned).toHaveBeenCalledWith('checkout refused: rate limit');
  });

  test('sets the default security headers on API answers', async () => {
    const response = await checkout();
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('strict-transport-security')).not.toBeNull();
    expect(response.headers.get('cross-origin-opener-policy')).toBe('same-origin');
  });

  test('refuses a body over 64 KB with 413', async () => {
    expect((await checkout({ ...checkoutBody, turnstileToken: 'x'.repeat(65 * 1024) })).status).toBe(413);
  });

  test('sets a request id header', async () => {
    const response = await exports.default.fetch('https://worker.example.com/api/elsewhere');
    expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('answers 404 as JSON for an unknown route', async () => {
    const response = await exports.default.fetch('https://worker.example.com/api/elsewhere');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Not found', requestId: response.headers.get('x-request-id') });
  });

  test('has no result check route any more', async () => {
    expect((await post('/result/check', {}, { Origin: shop })).status).toBe(404);
  });

  test('hides the internals of an error', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.1:443'));
    const response = await checkout();
    const text = await response.text();
    expect(response.status).toBe(500);
    expect(JSON.parse(text)).toEqual({ error: 'Internal server error', requestId: response.headers.get('x-request-id') });
    expect(text).not.toContain('ECONNREFUSED');
    expect(logged).toHaveBeenCalled();
  });
});
