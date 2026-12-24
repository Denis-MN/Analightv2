// Tests against local object storage (P0-09). Run with `pnpm test:storage`,
// which starts it first.
import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

if (existsSync('.env')) process.loadEnvFile('.env');

const conditions = ['source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['apps/*/test/storage/**/*.test.ts'],
    passWithNoTests: false,
    testTimeout: 20_000,
  },
});
