# Files, scripts and settings

## Files

- `src/index.ts`: the Hono app, its middleware and the error handlers; it exports the `Payment` class.
- `src/payment.ts`: the Durable Object, one payment each.
- `src/routes/checkout.ts`, `checkout-status.ts`, `callback.ts`: one file per route.
- `src/lib/launch.ts`: creates a launch. `zenpay.ts`: the fingerprint, the callback check and SHA3-512. `callback-token.ts`: the signed token. `catalogue.ts`: prices a cart. `payment-options.ts`: the payment methods and plugin options. `payment-status.ts`: the status mapping. `zenpay-lookup.ts`: the REST lookup. `retention.ts`: the 7 days.
- `src/routes/shop-page.ts`: `GET /`, the shop page with the Turnstile site key written in.
- `src/middleware/`: `allowed-website.ts`, `rate-limit.ts` and `bot-check.ts`.
- `public/products.json`: the catalogue.
- `public/images/`: the product photos.
- `public/index.html`, `public/result.html` and the shared `public/css/styles.css`, which holds the Zenith design tokens (light and dark, through `<html data-theme>`).
- `public/js/`: browser scripts with no framework and no build step. `theme.js` is a plain script in the page head so the theme is set before the first paint; the others are ES modules: `catalogue.js` (products and money), `turnstile.js` (the widget), `checkout.js` (the shop) and `result.js` (the result page).
- `public/assets/`: the Zenith logo and favicon files, one for each theme.
- `scripts/check-packages.mjs`: the check behind `pnpm run check:packages`.
- `docs/`: these pages and the screenshots in the README.

## Scripts

- `pnpm run dev`: runs the Worker on your computer at `https://localhost:7000`. Local secrets go in `.dev.vars`.
- `pnpm run deploy`: deploys the template defaults (the top level of `wrangler.jsonc`) to Cloudflare. `pnpm run deploy --env demo` deploys the demo environment.
- `pnpm run check:packages`: fails when a file other than `README.md`, `CHANGELOG.md` and the check script mentions the package family named in the README, in code, tests, config or the lockfile.
- `pnpm run typecheck`: checks the TypeScript of the Worker and the tests.
- `pnpm run lint`: checks the code with ESLint and typescript-eslint. Any warning fails it.
- `pnpm run format`: rewrites the files with Prettier.
- `pnpm run test`: runs the tests (`test/index.test.ts` for the routes, `test/zenpay.test.ts` for the fingerprint, the signed token and the callback check) inside the Workers runtime with Vitest and `@cloudflare/vitest-plugin`. They check the routes, the guards, the payment record, the log lines and that the pages are served. The tests use fake secrets from `vitest.config.ts`, a fake Turnstile answer and a fake ZenPay REST API, and they move the Worker's clock instead of waiting, so they call nothing outside.
- `pnpm run cf-typegen`: rewrites `worker-configuration.d.ts` after you change `wrangler.jsonc`.

## Settings in `wrangler.jsonc`

- `env.demo`: the demo environment (name `zp-hpp-template-v3`, the `routes` Custom Domain `hpp-demo.zenithpayments.support`, its own `vars`, and the non-inherited settings repeated). The top level has no `routes`, so a fresh deploy uses `workers.dev`.
- `ALLOWED_ORIGIN`: the website allowed to call `/api/v1/checkout` and `/api/v1/checkout/:mupid`. Empty (the default) means this Worker's own origin; the demo sets `https://hpp-demo.zenithpayments.support`.
- `TURNSTILE_SITE_KEY`: the Turnstile widget's site key, written into the shop page. The default is Cloudflare's test key; the demo sets its own widget's key.
- `ZENPAY_CHECKOUT_URL`: the ZenPay checkout address the plugin opens (`https://pay.sandbox.b2bpay.com.au/Online/v5`, the B2BPay sandbox, in this template).
- `ZENPAY_API_URL`: the ZenPay REST API address the lookup calls (`https://api.sandbox.b2bpay.com.au` in this template).
- `dev`: `pnpm run dev` serves `https://localhost:7000` (port 7000, https), the address a tunnel points at.
- `assets`: serves the `public` folder directly from Cloudflare, with no sign-in and without running the Worker, except `/`, which `run_worker_first: ["/"]` sends to the Worker first; a request that matches no file also reaches the Worker. `/result` is served from `result.html`. The `ASSETS` binding lets the Worker read `index.html` for `/` (the tests use it too).
- `durable_objects` and `exports`: the `PAYMENTS` binding and the SQLite-backed `Payment` class. `exports` is Cloudflare's declarative way to declare a Durable Object class; it is used instead of a `migrations` list.
- `ratelimits`: the `CHECKOUT_LIMITER` binding (10 requests per 60 seconds, namespace `1111`), the `STATUS_LIMITER` binding (60 requests per 60 seconds, namespace `1112`) and the `CALLBACK_LIMITER` binding (60 requests per 60 seconds, namespace `1113`). Namespace IDs are account-wide and must be unique in your account; zp-hpp-template uses `1101` to `1103`, so both templates can run in one account.
- `observability`: turns on Workers Logs, so console output and errors appear in the Cloudflare dashboard under the Worker's Logs.
- `secrets.required`: the six secrets in [Set up](set-up.md#set-up-by-hand) (repeated under `env.demo`).
