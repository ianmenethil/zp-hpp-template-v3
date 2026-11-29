import type { Context } from 'hono';
import { cors } from 'hono/cors';
import { createMiddleware } from 'hono/factory';

type AppContext = Context<{ Bindings: CloudflareBindings }>;

// The website allowed to call the API: `ALLOWED_ORIGIN`, or, when that is empty, this Worker's own origin.
const allowedOrigin = (c: AppContext) => c.env.ALLOWED_ORIGIN || new URL(c.req.url).origin;

// hono/csrf only checks form posts, and these routes take JSON, so the Origin header is compared by hand.
// Browsers leave Origin off a same-origin GET (Fetch standard), so such a request is let through only when the browser marks it
// `Sec-Fetch-Site: same-origin` and the Worker's own origin is the allowed website.
// `route` is the word that starts the log line of a refusal.
export const allowedWebsite = (route: string) => [
  cors({ origin: (origin, c: AppContext) => (origin === allowedOrigin(c) ? origin : null) }),
  createMiddleware<{ Bindings: CloudflareBindings }>(async (c, next) => {
    const origin = c.req.header('Origin');
    const allowed = allowedOrigin(c);
    if (origin === allowed) return next();
    const sameOrigin = c.req.header('Sec-Fetch-Site') === 'same-origin' && new URL(c.req.url).origin === allowed;
    if (origin === undefined && sameOrigin) return next();
    console.warn(`${route} refused: origin ${origin ?? 'none'} not allowed`);
    return c.body(null, 403);
  }),
];
