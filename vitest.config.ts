import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'apps/*/{src,test}/**/*.test.{ts,tsx}',
      'packages/*/{src,test}/**/*.test.{ts,tsx}',
      'tests/stack/**/*.test.ts',
    ],
    // Database tests run separately: pnpm test:db (vitest.db.config.ts).
    exclude: ['**/node_modules/**', 'packages/*/test/db/**', 'packages/*/test/isolation/**'],
    passWithNoTests: false,
  },
});
