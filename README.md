# ZenPay HPP template (v3 plugin)

A Cloudflare Worker for ZenPay's Hosted Payment Page (HPP) plugin, for a product checkout: every payment is mode 0, a one-off payment. It talks to three parties only: the shopper's browser, the Worker and ZenPay. The one outside call it makes besides ZenPay is Cloudflare Turnstile's bot check.

The shop page opens the payment window with the v3 plugin, `$.zpPayment(options).init()`, which needs jQuery and Bootstrap 5. This template uses no `@zp-hcp` package: the fingerprint and the callback check are in `src/lib/zenpay.ts`, the signed token is in `src/lib/callback-token.ts`, and SHA3-512, which Cloudflare's runtime does not have, comes from `@noble/hashes`. [zp-hpp-template](https://github.com/ianmenethil/zp-hpp-template) is the same shop built on the `@zp-hcp` packages. `pnpm run check:packages` fails when any file other than this README, the changelog and the check script mentions `zp-hcp`.

![The demo shop: three products, a cart, the customer's details, the Turnstile check and the Pay button](docs/images/shop.png)

## How it works

The Worker prices the cart, signs the payment and decides its status. What the shopper's browser reports never decides it: the status comes only from a ZenPay callback that passed both checks, or from the Worker's own lookup at ZenPay.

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
    loop Every 2 seconds while the answer is pending
        Browser->>Worker: GET /api/v1/checkout/{payment ID}
        Note over Worker: No callback 15 seconds after the return: looks the payment up at ZenPay
    end
    Worker-->>Browser: paid, failed or unconfirmed
```

![The result page after a sandbox payment, showing the status the Worker confirmed](docs/images/result.png)

## Set up

### Install with an AI agent

Paste this prompt into Claude Code, Codex, Gemini CLI, Cursor or any other AI coding agent:

```text
Install the ZenPay HPP template (v3) on my Cloudflare account by following the instructions here:
https://raw.githubusercontent.com/ianmenethil/zp-hpp-template-v3/main/.claude/INSTALLER.md
```

The agent asks for your settings, and asks before it changes anything in your Cloudflare account. You type your ZenPay credentials into a private file yourself; the agent never sees them. To read the instructions yourself first:

```bash
curl -fsSL https://raw.githubusercontent.com/ianmenethil/zp-hpp-template-v3/main/.claude/INSTALLER.md
```

### Set up by hand

1. `pnpm install`
2. Set the six secrets with `pnpm wrangler secret put <NAME>`: your ZenPay credentials, the Turnstile secret and the callback signing secret. The template uses Cloudflare's Turnstile test widget; a live shop needs its own widget.
3. Give the three rate limits `namespace_id` values no other Worker in your account uses.
4. `pnpm run deploy`

Each step in full, the demo environment and running the shop on your computer: [docs/set-up.md](docs/set-up.md).

## Documentation

- [Set up](docs/set-up.md): deploy by hand, the demo environment, try the shop on your computer, and what a live shop changes.
- [How it works](docs/how-it-works.md): the routes, the catalogue, the payment record and how the status is decided.
- [What guards the Worker](docs/security.md): the checks on each route, in order, and every log line.
- [Files, scripts and settings](docs/reference.md): what each file does, the `pnpm` scripts and the settings in `wrangler.jsonc`.

## License

Provided as is, without warranty of any kind, under the [MIT License](./LICENSE).
