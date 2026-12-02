# What guards the Worker

On every request (`src/index.ts`, Hono's built-in middleware):

- `secureHeaders` sets the standard security headers on the API answers, and on `GET /` without Cross-Origin-Opener-Policy, because `same-origin` stops the Turnstile widget loading. The other pages are static files that Cloudflare serves without the Worker, so they do not carry them.
- `requestId` gives each request an `X-Request-Id` header.
- There is no request logger, because it would write the callback's `t` token to the logs. Workers Logs records each request, and `redact_query_string` under `observability` in `wrangler.jsonc` asks it to drop query strings from logged URLs.
- `bodyLimit` answers 413 to a body over 64 KB.
- `app.onError` and `app.notFound` answer with JSON holding a short message and the request id, never an error's text or stack. The real error goes to `console.error`.

```mermaid
flowchart TD
    Checkout["POST /api/v1/checkout"] --> Site1{"Allowed website?"}
    Site1 -- no --> R403a["403"]
    Site1 -- yes --> Limit1{"Under 10 a minute<br/>for this visitor?"}
    Limit1 -- no --> R429a["429"]
    Limit1 -- yes --> Body1{"Body passes Zod?"}
    Body1 -- no --> R400a["400"]
    Body1 -- yes --> Bot{"Turnstile passes?"}
    Bot -- no --> R403b["403"]
    Bot -- yes --> Launch["Prices the cart, returns the launch"]

    Status["GET or PATCH /api/v1/checkout/{payment ID}"] --> Site2{"Allowed website?"}
    Site2 -- no --> R403c["403"]
    Site2 -- yes --> Limit2{"Under 60 a minute<br/>for this visitor?"}
    Limit2 -- no --> R429b["429"]
    Limit2 -- yes --> Token2{"Token valid for<br/>this payment?"}
    Token2 -- no --> R404a["404"]
    Token2 -- yes --> Answer["Answers or records the return"]

    Callback["POST /api/v1/callback?t=…"] --> Token3{"t valid?"}
    Token3 -- no --> R404b["404"]
    Token3 -- yes --> Limit3{"Under 60 a minute<br/>for this payment?"}
    Limit3 -- no --> R429c["429"]
    Limit3 -- yes --> Check["Checks the validationCode,<br/>always answers 200 OK"]
```

On `POST /api/v1/checkout`, in this order (`src/middleware/`):

1. `allowed-website.ts`: CORS from `hono/cors` names only the allowed website, which is `ALLOWED_ORIGIN`, or this Worker's own origin when `ALLOWED_ORIGIN` is empty; any other `Origin` gets 403. Browsers send no `Origin` on a same-origin GET, so a request without one is let through only when it carries `Sec-Fetch-Site: same-origin` and the Worker's own origin is the allowed website (the demo's status polling); any other request without `Origin` gets 403.
2. `rate-limit.ts`: `hono-rate-limiter` with the `CHECKOUT_LIMITER` binding allows 10 checkouts a minute for each visitor (`CF-Connecting-IP`) and answers 429 after that.
3. The request body is checked with Zod (`zValidator`), which answers 400 for a bad body (the rules are under [Routes](how-it-works.md#routes)).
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
