# Changelog

All notable changes to this template are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed

- The template uses no `@zp-hcp` package: the fingerprint, the callback check and the signed token are in `src/lib/zenpay.ts` and `src/lib/callback-token.ts`, with `@noble/hashes` for SHA3-512. `pnpm run check:packages` replaces `check:shared`.
- The shop page opens the plugin with `$.zpPayment`.
