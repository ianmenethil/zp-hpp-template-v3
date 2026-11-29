import { createMiddleware } from 'hono/factory';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

// Runs after the body is validated, so turnstileToken is a string.
export const botCheck = createMiddleware<{ Bindings: CloudflareBindings }>(async (c, next) => {
  const { turnstileToken } = await c.req.json<{ turnstileToken: string }>();
  const bot = await fetch(SITEVERIFY_URL, {
    method: 'POST',
    body: new URLSearchParams({ secret: c.env.TURNSTILE_SECRET_KEY, response: turnstileToken }),
  }).then((response) => response.json<{ success: boolean; 'error-codes'?: string[] }>());
  if (bot.success) return next();
  console.warn(`checkout refused: bot check failed ${bot['error-codes']?.join(',') || 'no error codes'}`);
  return c.body(null, 403);
});
