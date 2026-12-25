// Tests against the local login service (P0-07). Needs
// `docker compose --profile auth up -d --wait`. Run with `pnpm test:gotrue`.
import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

if (existsSync('.env')) process.loadEnvFile('.env');

const conditions = ['source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    // The mail tests use Mailpit, which starts with the login service.
    include: ['apps/*/test/gotrue/**/*.test.ts', 'apps/worker/test/mail/**/*.test.ts'],
    passWithNoTests: false,
    testTimeout: 20_000,
  },
});
