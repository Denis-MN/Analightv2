import { defineConfig } from 'vitest/config';

// The production images and the running production-like stack (P0-13).
// Start it first: pnpm prod:build && pnpm prod:up.
const conditions = ['source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['tests/prod/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
