import type { Context } from 'hono';
import { rateLimiter } from 'hono-rate-limiter';

type WorkerEnv = { Bindings: CloudflareBindings };

// `limiter` is the name of a Workers Rate Limiting binding in wrangler.jsonc; `route` is the word that starts the log line of a refusal.
// `countedFor` names what the limit counts requests for: the visitor's address, unless the route gives something else.
export const rateLimit = <E extends WorkerEnv = WorkerEnv>(
  limiter: 'CHECKOUT_LIMITER' | 'STATUS_LIMITER' | 'CALLBACK_LIMITER',
  route: string,
  countedFor: (c: Context<E>) => string = (c) => c.req.header('CF-Connecting-IP') ?? '',
) =>
  rateLimiter<E>({
    binding: (c) => c.env[limiter],
    keyGenerator: countedFor,
    handler: (c) => {
      console.warn(`${route} refused: rate limit`);
      return c.text('Too many requests, please try again later.', 429);
    },
  });
