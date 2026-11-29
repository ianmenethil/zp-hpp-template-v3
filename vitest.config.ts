import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          ALLOWED_ORIGIN: 'https://shop.example.com',
          ZENPAY_API_KEY: 'test-api-key',
          ZENPAY_MERCHANT_CODE: 'test-merchant-code',
          ZENPAY_USERNAME: 'test-username',
          ZENPAY_PASSWORD: 'test-password',
          TURNSTILE_SECRET_KEY: 'test-turnstile-secret',
          CALLBACK_TOKEN_SECRET: 'test-callback-token-secret-0123456789abcdef',
        },
      },
    }),
  ],
});
