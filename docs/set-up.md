# Set up

To have an AI coding agent do this for you, see [Install with an AI agent](../README.md#install-with-an-ai-agent).

`public/index.html` loads the plugin's `zenpay.payment.css` and `zenpay.payment.bs5.js` from `https://cdnuat.b2bpay.com.au`, the B2BPay sandbox CDN. For another program or environment, change that address together with `ZENPAY_CHECKOUT_URL` and `ZENPAY_API_URL`.

## Set up by hand

The top level of `wrangler.jsonc` holds the template's defaults, which the Deploy to Cloudflare button uses. The Worker gets its own `workers.dev` address, and nothing needs editing:

- `ALLOWED_ORIGIN` is empty: only this Worker's own address may call the API. If your shop is on another website, set it to that website, for example `https://shop.example.com`.
- `TURNSTILE_SITE_KEY` is Cloudflare's documented test site key `1x00000000000000000000AA`. Its widget shows "For testing only" and always passes. For a live shop, create your own widget in the Cloudflare dashboard (Turnstile), set its site key as `TURNSTILE_SITE_KEY` and its secret as the `TURNSTILE_SECRET_KEY` secret.
- `ZENPAY_CHECKOUT_URL` and `ZENPAY_API_URL` are the ZenPay sandbox addresses.

1. `pnpm install`
2. Set the secrets `ZENPAY_API_KEY`, `ZENPAY_MERCHANT_CODE`, `ZENPAY_USERNAME`, `ZENPAY_PASSWORD`, `TURNSTILE_SECRET_KEY` and `CALLBACK_TOKEN_SECRET` (at least 32 characters) with `pnpm wrangler secret put <NAME>`. `TURNSTILE_SECRET_KEY` must be the secret that matches `TURNSTILE_SITE_KEY`; for the test site key it is Cloudflare's documented test secret `1x0000000000000000000000000000000AA`.
3. Give the three rate limits (`CHECKOUT_LIMITER`, `STATUS_LIMITER` and `CALLBACK_LIMITER` under `ratelimits`) `namespace_id` values that no other Worker in your Cloudflare account uses: the IDs are account-wide.
4. `pnpm run deploy`. Wrangler prints a warning that `wrangler.jsonc` defines more than one environment and none was named; it deploys the top level.

The `demo` environment is this template's own demo at `https://hpp-demo.zenithpayments.support`: `pnpm run deploy --env demo`. It keeps the Worker name `zp-hpp-template-v3`, adds the Custom Domain route, sets `ALLOWED_ORIGIN` to the demo's address and `TURNSTILE_SITE_KEY` to the demo widget's site key, and repeats the settings an environment does not inherit (`vars`, `durable_objects`, `ratelimits`, `secrets`). The callback address `/api/v1/checkout` returns there is built on that host: `https://hpp-demo.zenithpayments.support/api/v1/callback?t=<token>`. zp-hpp-template's own demo is at `https://zp-hpp-template.zenithpayments.workers.dev`.

## Try the demo on your computer

The demo is served from the same Worker deployment as the API (the static files by Cloudflare, the API by the Worker): a made-up shop, Marlowe Street Goods, with three products, a cart (subtotal, GST included, total), the customer's name, email and optional reference, a Turnstile widget and a Pay button showing the total, plus the result page ZenPay sends the shopper back to. The page is wired to the ZenPay sandbox, so only use it with sandbox credentials. The header has the Zenith logo, a B2BPay badge, a Sandbox badge and a light and dark toggle; the choice is remembered in `localStorage`, and without one the page follows the system setting.

1. Copy `.dev.vars.example` to `.dev.vars` next to `wrangler.jsonc` (Git ignores `.dev.vars`), and fill in your sandbox values. The checkout and API addresses (`ZENPAY_CHECKOUT_URL`, `ZENPAY_API_URL`) and the Turnstile site key come from the top level of `wrangler.jsonc`, which is the default (Cloudflare's test site key), so the example's `TURNSTILE_SECRET_KEY` is the matching test secret. `ALLOWED_ORIGIN` is empty there, so the page at `https://localhost:7000` may call its own API. `.dev.vars.example` also lists the secrets the Deploy to Cloudflare button asks for, and the `cloudflare.bindings` descriptions in `package.json` explain each one there.
2. `pnpm run dev`, then open `https://localhost:7000/`.
3. Add a product, wait for the Turnstile widget to finish and press Pay. The Worker prices the cart. When the ZenPay modal finishes, ZenPay sends the shopper to `/result`, which shows "Confirming your payment" until the Worker has a status.

What to expect:

- ZenPay posts the signed callback to `/api/v1/callback`. When it is valid, the terminal that runs `pnpm run dev` (or Workers Logs in the Cloudflare dashboard, once deployed) shows `callback valid: payment <payment ID> status <status>`, and the result page shows the status. A callback that fails a check writes a `callback refused` line instead (see [What the Worker logs](security.md#what-the-worker-logs)).
- If no callback arrives (ZenPay cannot reach `localhost`), the result page shows the status the lookup finds 15 seconds after you return, or "We could not confirm your payment yet" after 60 seconds.
- For the callback to arrive the Worker needs an address on the internet: deploy it, or run `pnpm run dev` (it serves `https://localhost:7000`, set by the `dev` setting in `wrangler.jsonc`; the script's `--infer-origin-from-routes=false` stops Wrangler from rewriting the host the Worker sees to the `routes` hostname, so the callback address follows the tunnel) and point a tunnel at that address with certificate checks off (for example `cloudflared tunnel --no-tls-verify --url https://localhost:7000`). Open the page on the tunnel's address. The callback address is built on the host the request arrived on, so through a tunnel at `t.zenithpayments.support` it is `https://t.zenithpayments.support/api/v1/callback?t=<token>`. Over plain `http` the callback address would start with `http://`, and Cloudflare redirects a POST to it, which drops the callback. The callback address must start with `https://` and the address you opened.
- Cloudflare must let ZenPay's callback through to `/api/v1/callback`. A firewall rule that blocks an empty User-Agent blocks it, because ZenPay's callback sends none.
- `test/index.test.ts` shows both orders (callback then return, return then callback), the lookup and the unconfirmed rule without ZenPay.

## A live shop

`pnpm run deploy` publishes the pages with the Worker. For a live shop, delete the `public` folder, the `assets` setting in `wrangler.jsonc` and the demo page tests, and build your own pages with your own Turnstile widget's site key.
