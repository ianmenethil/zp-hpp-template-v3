import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';

// `GET /` is the only page that passes through the Worker (`assets.run_worker_first: ["/"]`): the Worker writes the `TURNSTILE_SITE_KEY`
// setting into the page's `<meta name="turnstile-site-key">` with HTMLRewriter, so the key is a setting and not code.
// No Cross-Origin-Opener-Policy: with `same-origin` on this page the Turnstile widget never loads, so Pay would stay off.
const shopPage = new Hono<{ Bindings: CloudflareBindings }>().get('/', secureHeaders({ crossOriginOpenerPolicy: false }), async (c) => {
  // The page changes with the setting, so the browser's copy is never revalidated against the asset's own ETag.
  const request = new Request(c.req.raw);
  request.headers.delete('If-None-Match');
  request.headers.delete('If-Modified-Since');
  const asset = await c.env.ASSETS.fetch(request);
  const rewritten = new HTMLRewriter()
    .on('meta[name="turnstile-site-key"]', {
      element(meta) {
        meta.setAttribute('content', c.env.TURNSTILE_SITE_KEY);
      },
    })
    .transform(asset);
  // A copy, because the asset's own headers are read-only and the middleware adds headers.
  const page = new Response(rewritten.body, rewritten);
  page.headers.delete('ETag');
  page.headers.set('Cache-Control', 'no-cache');
  return page;
});

export default shopPage;
