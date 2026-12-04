// Entry point for `pnpm db:seed` (P0-02). The guard always runs first.
// Synthetic labs, staff and patients arrive with the schema in P0-03.
import { assertSeedAllowed } from './guard.js';

assertSeedAllowed({
  databaseUrl: process.env['DATABASE_OWNER_URL'],
  labflowEnv: process.env['LABFLOW_ENV'],
  nodeEnv: process.env['NODE_ENV'],
});

process.stdout.write(
  'Seed guard passed: local database. No seed data yet. Synthetic labs arrive in P0-03.\n',
);
