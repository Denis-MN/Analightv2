import { defineConfig } from 'vitest/config';

// Tests read workspace packages from source ("source" export condition), the
// same as lint and typecheck. Only the build and production use dist.
const conditions = ['source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: [
      'apps/*/{src,test}/**/*.test.{ts,tsx}',
      'packages/*/{src,test}/**/*.test.{ts,tsx}',
      'tests/stack/**/*.test.ts',
      'tools/*/test/**/*.test.ts',
    ],
    // Database tests run separately: pnpm test:db (vitest.db.config.ts).
    // Login service and mail tests too: pnpm test:gotrue (vitest.gotrue.config.ts),
    // and storage tests: pnpm test:storage (vitest.storage.config.ts).
    exclude: [
      '**/node_modules/**',
      'packages/*/test/db/**',
      'packages/*/test/isolation/**',
      'apps/*/test/db/**',
      'apps/*/test/gotrue/**',
      'apps/worker/test/mail/**',
      'apps/*/test/storage/**',
    ],
    passWithNoTests: false,
  },
});
