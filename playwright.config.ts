// End to end tests against the production build (P0-13, D-76). Start it first:
// pnpm prod:build && pnpm prod:up. Uses the Chrome already on the machine.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  // A test that passes only the second time is a broken test.
  retries: 0,
  forbidOnly: Boolean(process.env['CI']),
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:8080',
    channel: 'chrome',
    // No traces, videos or pictures: they would hold passwords and codes.
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
