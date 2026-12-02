# Changelog

All notable changes to this template are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- `.claude/INSTALLER.md`, a playbook an AI coding agent follows to install the template on a person's own Cloudflare account, with a pointer in the README.
- Screenshots of the shop and result pages and Mermaid diagrams of the payment flow; the README is now an overview, and the detail is in `docs/` (set up, how it works, what guards the Worker, files and settings).

### Changed

- The template uses no `@zp-hcp` package: the fingerprint, the callback check and the signed token are in `src/lib/zenpay.ts` and `src/lib/callback-token.ts`, with `@noble/hashes` for SHA3-512. `pnpm run check:packages` replaces `check:shared`.
- The shop page opens the plugin with `$.zpPayment`.
- The callback rate limit counts 60 requests a minute for each payment, after the token check. It counted for each sender, and every callback comes from ZenPay's servers.
- The callback answers 404 for a token of a mode other than a one-off payment, the only mode its `validationCode` check hashes.
- Hex values are compared with the Workers runtime's `crypto.subtle.timingSafeEqual`, and `tsconfig.json` sets `lib` to `ES2024` so the runtime's types are the ones checked.
- hono 4.13.23, wrangler 4.169.1, vitest 5.1.2, `@cloudflare/vitest-plugin` 1.10.1 and eslint 10.16.0.

### Removed

- The Worker no longer prints its route list when it starts.
