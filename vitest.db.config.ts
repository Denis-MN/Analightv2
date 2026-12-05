// Database tests (P0-03). Need the local stack: pnpm stack:up.
// `pnpm test:db` resets labflow_test, then runs these one file at a time,
// because some files create and drop tables.
import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

if (existsSync('.env')) process.loadEnvFile('.env');

export default defineConfig({
  test: {
    include: ['packages/*/test/db/**/*.test.ts', 'packages/*/test/isolation/**/*.test.ts'],
    fileParallelism: false,
    passWithNoTests: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
