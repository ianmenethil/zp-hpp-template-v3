import { rateLimiter } from 'hono-rate-limiter';

// `limiter` is the name of a Workers Rate Limiting binding in wrangler.jsonc; `route` is the word that starts the log line of a refusal.
export const rateLimit = (limiter: 'CHECKOUT_LIMITER' | 'STATUS_LIMITER' | 'CALLBACK_LIMITER', route: string) =>
  rateLimiter<{ Bindings: CloudflareBindings }>({
    binding: (c) => c.env[limiter],
    keyGenerator: (c) => c.req.header('CF-Connecting-IP') ?? '',
    handler: (c) => {
      console.warn(`${route} refused: rate limit`);
      return c.text('Too many requests, please try again later.', 429);
    },
  });
