# How it works

The status of a payment comes only from the Worker: from a ZenPay callback that passed both checks, or from the Worker's own lookup at ZenPay's REST API. What the shopper's browser reports never decides it.

```mermaid
flowchart LR
    Browser["Shopper's browser<br/>shop page and result page"]
    subgraph Cloudflare
        Assets["Static files<br/>public/"]
        Worker["Worker<br/>src/index.ts"]
        Payment[("Payment record<br/>one Durable Object each")]
    end
    ZenPay["ZenPay<br/>checkout and REST API"]
    Turnstile["Cloudflare Turnstile"]

    Browser -->|pages, scripts, products.json| Assets
    Browser -->|/api/v1/checkout| Worker
    Worker -->|bot check| Turnstile
    Worker --> Payment
    Browser -->|the plugin opens the checkout| ZenPay
    ZenPay -->|callback| Worker
    Worker -->|lookup| ZenPay
```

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

```mermaid
stateDiagram-v2
    [*] --> pending: checkout, callback or return creates the record
    pending --> paid: callback or lookup says paid
    pending --> failed: callback or lookup says failed
    pending --> unconfirmed: still pending 60 seconds after the return
    unconfirmed --> paid: a later callback
    unconfirmed --> failed: a later callback
    paid --> [*]: deleted 7 days after it was created
    failed --> [*]: deleted 7 days after it was created
```

`paid` and `failed` are final and never change again. `unconfirmed` is not final: a callback that arrives later still sets the record. An alarm deletes the record 7 days after it was created, the same time the signed token expires, whatever its status.

Every method takes the amount from the signed token and creates the record when it is missing, so a callback and the shopper's return work in either order.

## The return and status flow

```mermaid
sequenceDiagram
    participant Browser as Shopper's browser
    participant Worker
    participant ZenPay

    Browser->>Worker: POST /api/v1/checkout with the cart and the Turnstile token
    Note over Worker: Prices the cart, signs the launch, records the payment as pending
    Worker-->>Browser: The launch
    Browser->>ZenPay: The plugin opens the checkout and the shopper pays
    ZenPay->>Worker: Callback to /api/v1/callback?t=…
    Note over Worker: Checks t and the validationCode, records paid or failed
    ZenPay-->>Browser: Redirects the shopper to /result
    Browser->>Worker: PATCH /api/v1/checkout/{payment ID} with the five reported fields
    loop Every 2 seconds while the answer is pending
        Browser->>Worker: GET /api/v1/checkout/{payment ID}
        Note over Worker: No callback 15 seconds after the return: looks the payment up at ZenPay once
    end
    Worker-->>Browser: paid, failed or unconfirmed
```

1. The shop page asks `/api/v1/checkout` for a launch and stores `{ t, merchantUniquePaymentId }` in `sessionStorage` under `zpLaunch` (each press of Pay replaces it). It opens the ZenPay modal.
2. ZenPay redirects the shopper to `/result` with its query. `public/js/result.js` reads only `MerchantUniquePaymentId`, `PaymentReference`, `PaymentStatus`, `PaymentStatusString` and `BaseAmount`, then clears the address with `history.replaceState`. The rest of that query holds card and customer details; it is never stored or logged.
3. It sends the fields with `PATCH /api/v1/checkout/:mupid`. If `sessionStorage` has no token it says the payment cannot be found in this browser.
4. It then asks `GET /api/v1/checkout/:mupid` every 2 seconds while the answer is `pending`, with a spinner and "Confirming your payment". The browser stops after about 40 asks; the Worker's clock decides everything else.
5. The Worker answers from the record. A callback already recorded is returned. Otherwise, 15 seconds after the shopper returned, it looks the payment up at ZenPay once. If the payment is still pending 60 seconds after the shopper returned, it becomes `unconfirmed`. Asking before any return counts as the return.
6. A callback that arrives later still sets the record, so reopening `/result` shows the final status.

The lookup is `GET {ZENPAY_API_URL}/v2/payments/uniqueId/{mupid}` with the `Api-Key` header and `Authorization: Basic base64(ZENPAY_USERNAME:ZENPAY_PASSWORD)` (the REST API needs both). It reads `paymentStatus`, `baseAmount`, `paymentReference` and `merchantUniquePaymentId` leniently, and accepts a final status only when ZenPay's `baseAmount` equals the recorded amount. A 404 or an unfinished status keeps the payment pending.

## Status mapping

`src/lib/payment-status.ts`:

- A callback's numeric `paymentStatus` (`PAYMENT_STATUS` in `src/lib/zenpay.ts`, from the ZenPay hosted checkout callback reference): `3` is paid; `1` Error, `4` Failed and `5` Cancelled are failed; `0` Pending, `7` InProgress and `6` Suppressed stay pending.
- The lookup's text `paymentStatus` (ZenPay Payments API): `Successful`, including its Refunded and Recalled forms, is paid; `Failed`, `Cancelled` and `Error` are failed; `Pending`, `Submitted`, `InProgress`, `Pending 3DS check`, `Suppressed` and anything unknown stay pending.
