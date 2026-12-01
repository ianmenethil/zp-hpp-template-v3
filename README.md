# ZenPay HPP template (v3 plugin)

A Cloudflare Worker for ZenPay's Hosted Payment Page (HPP) plugin, for a product checkout: every payment is mode 0, a one-off payment. It talks to three parties only: the shopper's browser, the Worker and ZenPay. The one outside call it makes besides ZenPay is Cloudflare Turnstile's bot check.

The shop page opens the payment window with the v3 plugin, `$.zpPayment(options).init()`, which needs jQuery and Bootstrap 5. This template uses no `@zp-hcp` package: the fingerprint and the callback check are in `src/lib/zenpay.ts`, the signed token is in `src/lib/callback-token.ts`, and SHA3-512, which Cloudflare's runtime does not have, comes from `@noble/hashes`. [zp-hpp-template](https://github.com/ianmenethil/zp-hpp-template) is the same shop built on the `@zp-hcp` packages. `pnpm run check:packages` fails when any file other than this README, the changelog and the check script mentions `zp-hcp`.

`public/index.html` loads the plugin's `zenpay.payment.css` and `zenpay.payment.bs5.js` from `https://cdnuat.b2bpay.com.au`, the B2BPay sandbox CDN. For another program or environment, change that address together with `ZENPAY_CHECKOUT_URL` and `ZENPAY_API_URL`.

The status of a payment comes only from the Worker: from a ZenPay callback that passed both checks, or from the Worker's own lookup at ZenPay's REST API. What the shopper's browser reports never decides it.

## Routes

- `POST /api/v1/checkout` (`src/routes/checkout.ts`) with `{ turnstileToken, items: [{ id, quantity }], customer: { name, email, reference? } }` prices the cart and returns the whole launch, which the browser passes to `$.zpPayment`. The Worker prices the cart from the catalogue (below), so the browser never sends an amount. The launch (the `Launch` type, built in `src/lib/launch.ts`) holds `url` (the checkout address), `apiKey`, `merchantCode`, `mode` (always 0), `paymentAmount`, `merchantUniquePaymentId`, `timestamp`, `fingerprint`, `callbackUrl`, `redirectUrl` (`/result` on the Worker's own origin), `customerName`, `customerEmail`, `customerReference` (the reference, or the payment ID when it is empty) and the payment options from `src/lib/payment-options.ts`. The API key is the plugin's own client-side value; the username, the password and the callback secret never leave the Worker. It then records the payment as pending. The customer's details only fill the launch: they are not stored in the payment record and never logged.
- The request is checked with Zod: at least one item; each `id` unique and in the catalogue; each `quantity` a whole number from 1 to 10; `name` 1 to 100 characters; `email` valid and at most 254 characters; `reference` optional, at most 50 characters. Anything else answers 400.
- `POST /api/v1/callback?t=<token>` (`src/routes/callback.ts`) is ZenPay's callback. `t` is an HMAC-signed token from `POST /api/v1/checkout` that carries the mode, amount, payment ID and timestamp, and is valid for 7 days. A callback that passes the `t` check and the `validationCode` check is recorded as paid or failed. Repeat callbacks answer `200 OK` and change nothing once the status is final.
- `PATCH /api/v1/checkout/:mupid` (`src/routes/checkout-status.ts`) with `{ reported }` is the shopper's return. `reported` holds the five safe fields of ZenPay's redirect (below). It works once: the first accepted call stores them as "browser reported" and sets the returned time; a later call answers 409 and changes nothing.
- `GET /api/v1/checkout/:mupid` (same file) is the status the result page asks for every 2 seconds. It answers `{ status, source, paymentReference, amount, reported }`.
- Both `/api/v1/checkout/:mupid` methods take the signed token in the `X-Payment-Token` header, never in the address, so it cannot land in a log. They answer 404 for a missing, bad, expired or foreign token (one for another payment ID).
- `GET /` (`src/routes/shop-page.ts`) is the demo shop. It is the one page that runs the Worker first (`assets.run_worker_first: ["/"]`): the Worker reads `public/index.html` through the `ASSETS` binding and uses `HTMLRewriter` to write the `TURNSTILE_SITE_KEY` setting into `<meta name="turnstile-site-key">`, which `public/js/turnstile.js` reads. The answer is marked `Cache-Control: no-cache`, because it changes with the setting.
- Cloudflare serves the rest of the `public` folder directly (static assets, no sign-in): `/result` is the page ZenPay sends the shopper back to (`public/result.html`, found through the default `auto-trailing-slash` handling), and the CSS, scripts, logos and `/products.json` are the files the pages load. A request that matches no file reaches the Worker, which only has the routes above and answers 404 JSON for anything else.

## The catalogue

`public/products.json` is the one catalogue: an array of `{ id, name, description, priceCents, image }`. The shop page fetches it to draw the products, and the Worker imports it at build time (Wrangler's esbuild inlines `.json` imports) to price a cart in `src/lib/catalogue.ts`. Prices live nowhere else.

The product photos are in `public/images/` (800 × 800 WebP), from Unsplash under the free Unsplash License: `tote.webp` by Brando Makes Branding (unsplash.com/photos/smTDI-z1rlY), `mug.webp` by Samantha Ram (unsplash.com/photos/Ha5_JcYArf0), `notebook.webp` by Brando Makes Branding (unsplash.com/photos/TPoARluSmYs).

## The payment record

One Durable Object per payment (`src/payment.ts`, class `Payment`, binding `PAYMENTS`), addressed by name: the payment ID (`merchantUniquePaymentId`, "mupid"). It is SQLite-backed, which the Workers Free plan supports, and declared in `wrangler.jsonc` with the `exports` field. It holds:

- the amount and the time it was created;
- the status: `pending`, `paid`, `failed` or `unconfirmed`;
- the source of a final status: `callback` or `lookup`;
- ZenPay's payment reference;
- the time the shopper returned and whether the lookup has run;
- the browser-reported fields.

`paid` and `failed` are final and never change again. `unconfirmed` is not final: a callback that arrives later still sets the record. An alarm deletes the record 7 days after it was created, the same time the signed token expires.

Every method takes the amount from the signed token and creates the record when it is missing, so a callback and the shopper's return work in either order.

## The return and status flow

1. The shop page asks `/api/v1/checkout` for a launch and stores `{ t, merchantUniquePaymentId }` in `sessionStorage` under `zpLaunch` (each press of Pay replaces it). It opens the ZenPay modal.
2. ZenPay redirects the shopper to `/result` with its query. `public/js/result.js` reads only `MerchantUniquePaymentId`, `PaymentReference`, `PaymentStatus`, `PaymentStatusString` and `BaseAmount`, then clears the address with `history.replaceState`. The rest of that query holds card and customer details; it is never stored or logged.
3. It sends the fields with `PATCH /api/v1/checkout/:mupid`. If `sessionStorage` has no token it says the payment cannot be found in this browser.
4. It then asks `GET /api/v1/checkout/:mupid` every 2 seconds while the answer is `pending`, with a spinner and "Confirming your payment". The browser stops after about 40 asks; the Worker's clock decides everything else.
5. The Worker answers from the record. A callback already recorded is returned. Otherwise, 15 seconds after the shopper returned, it looks the payment up at ZenPay once. If the payment is still pending 60 seconds after the shopper returned, it becomes `unconfirmed`. Asking before any return counts as the return.
6. A callback that arrives later still sets the record, so reopening `/result` shows the final status.

The lookup is `GET {ZENPAY_API_URL}/v2/payments/uniqueId/{mupid}` with the `Api-Key` header and `Authorization: Basic base64(ZENPAY_USERNAME:ZENPAY_PASSWORD)` (the REST API needs both). It reads `paymentStatus`, `baseAmount`, `paymentReference` and `merchantUniquePaymentId` leniently, and accepts a final status only when ZenPay's `baseAmount` equals the recorded amount. A 404 or an unfinished status keeps the payment pending.

Status mapping (`src/lib/payment-status.ts`):

- A callback's numeric `paymentStatus` (`PAYMENT_STATUS` in `src/lib/zenpay.ts`, from the ZenPay hosted checkout callback reference): `3` is paid; `1` Error, `4` Failed and `5` Cancelled are failed; `0` Pending, `7` InProgress and `6` Suppressed stay pending.
- The lookup's text `paymentStatus` (ZenPay Payments API): `Successful`, including its Refunded and Recalled forms, is paid; `Failed`, `Cancelled` and `Error` are failed; `Pending`, `Submitted`, `InProgress`, `Pending 3DS check`, `Suppressed` and anything unknown stay pending.

## Set up

### Install with an AI agent

Instead of the steps below, paste this prompt into Claude Code, Codex, Gemini CLI, Cursor or any other AI coding agent:

```text
Install the ZenPay HPP template (v3) on my Cloudflare account by following the instructions here:
https://raw.githubusercontent.com/ianmenethil/zp-hpp-template-v3/main/.claude/INSTALLER.md
```

The agent asks for your settings, and asks before it changes anything in your Cloudflare account. You type your ZenPay credentials into a private file yourself; the agent never sees them. To read the instructions yourself first:

```bash
curl -fsSL https://raw.githubusercontent.com/ianmenethil/zp-hpp-template-v3/main/.claude/INSTALLER.md
```

### Set up by hand

The top level of `wrangler.jsonc` holds the template's defaults, which the Deploy to Cloudflare button uses. The Worker gets its own `workers.dev` address, and nothing needs editing:

- `ALLOWED_ORIGIN` is empty: only this Worker's own address may call the API. If your shop is on another website, set it to that website, for example `https://shop.example.com`.
- `TURNSTILE_SITE_KEY` is Cloudflare's documented test site key `1x00000000000000000000AA`. Its widget shows "For testing only" and always passes. For a live shop, create your own widget in the Cloudflare dashboard (Turnstile), set its site key as `TURNSTILE_SITE_KEY` and its secret as the `TURNSTILE_SECRET_KEY` secret.
- `ZENPAY_CHECKOUT_URL` and `ZENPAY_API_URL` are the ZenPay sandbox addresses.

1. `pnpm install`
2. Set the secrets `ZENPAY_API_KEY`, `ZENPAY_MERCHANT_CODE`, `ZENPAY_USERNAME`, `ZENPAY_PASSWORD`, `TURNSTILE_SECRET_KEY` and `CALLBACK_TOKEN_SECRET` (at least 32 characters) with `pnpm wrangler secret put <NAME>`. `TURNSTILE_SECRET_KEY` must be the secret that matches `TURNSTILE_SITE_KEY`; for the test site key it is Cloudflare's documented test secret `1x0000000000000000000000000000000AA`.
3. Give the three rate limits (`CHECKOUT_LIMITER`, `STATUS_LIMITER` and `CALLBACK_LIMITER` under `ratelimits`) `namespace_id` values that no other Worker in your Cloudflare account uses: the IDs are account-wide.
4. `pnpm run deploy`. Wrangler prints a warning that `wrangler.jsonc` defines more than one environment and none was named; it deploys the top level.

The `demo` environment is this template's own demo at `https://hpp-demo.zenithpayments.support`: `pnpm run deploy --env demo`. It keeps the Worker name `zp-hpp-template-v3`, adds the Custom Domain route, sets `ALLOWED_ORIGIN` to the demo's address and `TURNSTILE_SITE_KEY` to the demo widget's site key, and repeats the settings an environment does not inherit (`vars`, `durable_objects`, `ratelimits`, `secrets`). The callback address `/api/v1/checkout` returns there is built on that host: `https://hpp-demo.zenithpayments.support/api/v1/callback?t=<token>`. zp-hpp-template's own demo is at `https://zp-hpp-template.zenithpayments.workers.dev`.

## Try the demo

The demo is served from the same Worker deployment as the API (the static files by Cloudflare, the API by the Worker): a made-up shop, Marlowe Street Goods, with three products, a cart (subtotal, GST included, total), the customer's name, email and optional reference, a Turnstile widget and a Pay button showing the total, plus the result page ZenPay sends the shopper back to. The page is wired to the ZenPay sandbox, so only use it with sandbox credentials. The header has the Zenith logo, a B2BPay badge, a Sandbox badge and a light and dark toggle; the choice is remembered in `localStorage`, and without one the page follows the system setting.

1. Copy `.dev.vars.example` to `.dev.vars` next to `wrangler.jsonc` (Git ignores `.dev.vars`), and fill in your sandbox values. The checkout and API addresses (`ZENPAY_CHECKOUT_URL`, `ZENPAY_API_URL`) and the Turnstile site key come from the top level of `wrangler.jsonc`, which is the default (Cloudflare's test site key), so the example's `TURNSTILE_SECRET_KEY` is the matching test secret. `ALLOWED_ORIGIN` is empty there, so the page at `https://localhost:7000` may call its own API. `.dev.vars.example` also lists the secrets the Deploy to Cloudflare button asks for, and the `cloudflare.bindings` descriptions in `package.json` explain each one there.

2. `pnpm run dev`, then open `https://localhost:7000/`.
3. Add a product, wait for the Turnstile widget to finish and press Pay. The Worker prices the cart. When the ZenPay modal finishes, ZenPay sends the shopper to `/result`, which shows "Confirming your payment" until the Worker has a status.

What to expect:

- ZenPay posts the signed callback to `/api/v1/callback`. When it is valid, the terminal that runs `pnpm run dev` (or Workers Logs in the Cloudflare dashboard, once deployed) shows `callback valid: payment <payment ID> status <status>`, and the result page shows the status. A callback that fails a check writes a `callback refused` line instead (see [What the Worker logs](#what-the-worker-logs)).
- If no callback arrives (ZenPay cannot reach `localhost`), the result page shows the status the lookup finds 15 seconds after you return, or "We could not confirm your payment yet" after 60 seconds.
- For the callback to arrive the Worker needs an address on the internet: deploy it, or run `pnpm run dev` (it serves `https://localhost:7000`, set by the `dev` setting in `wrangler.jsonc`; the script's `--infer-origin-from-routes=false` stops Wrangler from rewriting the host the Worker sees to the `routes` hostname, so the callback address follows the tunnel) and point a tunnel at that address with certificate checks off (for example `cloudflared tunnel --no-tls-verify --url https://localhost:7000`). Open the page on the tunnel's address. The callback address is built on the host the request arrived on, so through a tunnel at `t.zenithpayments.support` it is `https://t.zenithpayments.support/api/v1/callback?t=<token>`. Over plain `http` the callback address would start with `http://`, and Cloudflare redirects a POST to it, which drops the callback. The callback address must start with `https://` and the address you opened.
- Cloudflare must let ZenPay's callback through to `/api/v1/callback`. A firewall rule that blocks an empty User-Agent blocks it, because ZenPay's callback sends none.
- `test/index.test.ts` shows both orders (callback then return, return then callback), the lookup and the unconfirmed rule without ZenPay.

`pnpm run deploy` publishes the pages with the Worker. For a live shop, delete the `public` folder, the `assets` setting in `wrangler.jsonc` and the demo page tests, and build your own pages with your own Turnstile widget's site key.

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

## Scripts

- `pnpm run dev`: runs the Worker on your computer at `https://localhost:7000`. Local secrets go in `.dev.vars`.
- `pnpm run deploy`: deploys the template defaults (the top level of `wrangler.jsonc`) to Cloudflare. `pnpm run deploy --env demo` deploys the demo environment.
- `pnpm run check:packages`: fails when a file other than `README.md`, `CHANGELOG.md` and the check script mentions `zp-hcp`, in code, tests, config or the lockfile.
- `pnpm run typecheck`: checks the TypeScript of the Worker and the tests.
- `pnpm run lint`: checks the code with ESLint and typescript-eslint. Any warning fails it.
- `pnpm run format`: rewrites the files with Prettier.
- `pnpm run test`: runs the tests (`test/index.test.ts` for the routes, `test/zenpay.test.ts` for the fingerprint, the signed token and the callback check) inside the Workers runtime with Vitest and `@cloudflare/vitest-plugin`. They check the routes, the guards, the payment record, the log lines and that the pages are served. The tests use fake secrets from `vitest.config.ts`, a fake Turnstile answer and a fake ZenPay REST API, and they move the Worker's clock instead of waiting, so they call nothing outside.
- `pnpm run cf-typegen`: rewrites `worker-configuration.d.ts` after you change `wrangler.jsonc`.

## What guards the Worker

On every request (`src/index.ts`, Hono's built-in middleware):

- `secureHeaders` sets the standard security headers on the API answers, and on `GET /` without Cross-Origin-Opener-Policy, because `same-origin` stops the Turnstile widget loading. The other pages are static files that Cloudflare serves without the Worker, so they do not carry them.
- `requestId` gives each request an `X-Request-Id` header.
- There is no request logger, because it would write the callback's `t` token to the logs. Workers Logs records each request, and `redact_query_string` under `observability` in `wrangler.jsonc` asks it to drop query strings from logged URLs.
- `bodyLimit` answers 413 to a body over 64 KB.
- `app.onError` and `app.notFound` answer with JSON holding a short message and the request id, never an error's text or stack. The real error goes to `console.error`.

On `POST /api/v1/checkout`, in this order (`src/middleware/`):

1. `allowed-website.ts`: CORS from `hono/cors` names only the allowed website, which is `ALLOWED_ORIGIN`, or this Worker's own origin when `ALLOWED_ORIGIN` is empty; any other `Origin` gets 403. Browsers send no `Origin` on a same-origin GET, so a request without one is let through only when it carries `Sec-Fetch-Site: same-origin` and the Worker's own origin is the allowed website (the demo's status polling); any other request without `Origin` gets 403.
2. `rate-limit.ts`: `hono-rate-limiter` with the `CHECKOUT_LIMITER` binding allows 10 checkouts a minute for each visitor (`CF-Connecting-IP`) and answers 429 after that.
3. The request body is checked with Zod (`zValidator`), which answers 400 for a bad body (the rules are under Routes).
4. `bot-check.ts`: Turnstile's siteverify answers 403 when the token fails.

On `/api/v1/checkout/:mupid`, in this order: the same website check, then the `STATUS_LIMITER` binding (60 requests a minute for each visitor, 429 after that), then the token check, then (for `PATCH`) the Zod check of `{ reported }`: the five fields are strings of at most 100 characters, and a reported payment ID must equal `:mupid` (400 otherwise).

`/api/v1/callback` first answers 404 unless `t` is a valid, unexpired token for a one-off payment with an amount. It then goes through the `CALLBACK_LIMITER` binding (60 requests a minute for each payment, 429 after that). The limit counts by payment, not by sender, because every callback comes from ZenPay's servers. After that it always answers `200 OK` without detail, whether or not the body is JSON and the `validationCode` matches.

## What the Worker logs

Plain one-line `console.log` (accepted, valid) and `console.warn` (refused, invalid) strings, shown in the terminal that runs `pnpm run dev` and in Workers Logs once deployed. A secret, the API key, the merchant code, the fingerprint, the `t` token, a `validationCode`, the customer's name, email and reference, and card data are never logged.

- `checkout accepted: payment <id> amount <a>`
- `checkout refused: origin <Origin header or none> not allowed`
- `checkout refused: rate limit`
- `callback refused: rate limit`
- `checkout refused: invalid body`
- `checkout refused: bot check failed <Turnstile error codes>`
- `callback refused: token missing or invalid (<no t | malformed | bad-signature | expired | not a one-off payment | no amount>)`
- `callback refused: body is not JSON (payment <id>)`
- `callback refused: validationCode did not match payment <id> (<the reason>)`
- `callback valid: payment <id> status <n>`
- `payment <id> <paid|failed> from <callback|lookup>`
- `payment <id> unconfirmed after <n> seconds`
- `return recorded: payment <id> browser reported status <text or none>`
- `lookup used: payment <id> status <ZenPay's text>`
- `lookup found nothing`, after one of:
- `lookup failed: payment <id> ZenPay answered <HTTP status>` (404: no such payment yet; 401: wrong API key, username or password; 403: the merchant permission is off)
- `lookup failed: payment <id> ZenPay could not be reached`
- `lookup failed: payment <id> ZenPay's answer could not be read`
- `lookup refused: payment <id> does not match what ZenPay holds`
- `payment refused: origin <Origin header or none> not allowed`
- `payment refused: rate limit`
- `payment refused: token missing`
- `payment refused: token invalid (<malformed | bad-signature | expired>)`
- `payment refused: token is for another payment`
- `payment refused: invalid body`
- `payment refused: reported payment ID does not match the token`
- `payment refused: return of payment <id> is already recorded`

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
- `secrets.required`: the six secrets above (repeated under `env.demo`).

## License

Provided as is, without warranty of any kind, under the [MIT License](./LICENSE).
