import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { showRoutes } from 'hono/dev';
import { HTTPException } from 'hono/http-exception';
import { requestId } from 'hono/request-id';
import { secureHeaders } from 'hono/secure-headers';
import callback from './routes/callback';
import checkout from './routes/checkout';
import checkoutStatus from './routes/checkout-status';
import shopPage from './routes/shop-page';

export { Payment } from './payment';

// Cloudflare serves `public/` directly (CSS, scripts, `result.html`, `products.json`, images). Only `/` (`assets.run_worker_first`) and a
// request that matches no file reach this Worker: `/` is the shop page with the Turnstile site key written in, the rest is the API.
const app = new Hono<{ Bindings: CloudflareBindings }>();

// No request logger: it would write the callback's `t` token into the logs. Workers Logs records each request, set to drop the query.
app.use(requestId(), bodyLimit({ maxSize: 64 * 1024 }));
app.use('/api/*', secureHeaders());

app.route('/', shopPage);
app.route('/api/v1/checkout/:mupid', checkoutStatus);
app.route('/api/v1/checkout', checkout);
app.route('/api/v1/callback', callback);

app.notFound((c) => c.json({ error: 'Not found', requestId: c.get('requestId') }, 404));
app.onError((err, c) => {
  console.error(c.get('requestId'), err);
  const status = err instanceof HTTPException ? err.status : 500;
  return c.json({ error: status === 500 ? 'Internal server error' : 'Request failed', requestId: c.get('requestId') }, status);
});

showRoutes(app);

export default app;
