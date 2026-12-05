// Entry point for `pnpm db:seed` (P0-02, P0-03). Both guard steps run first:
// the environment and URL checks, then the 'local' marker read from the
// catalog (SEC-C-04, SEC-C-11). Idempotent: running it twice changes nothing.
import pg from 'pg';
import { SEED_TENANTS } from '../seed/data.js';
import {
  assertLocalMarker,
  assertSeedAllowed,
  MARKER_QUERY,
  markerFromConfig,
} from '../seed/guard.js';

const databaseUrl = process.env['DATABASE_OWNER_URL'];
assertSeedAllowed({
  databaseUrl,
  labflowEnv: process.env['LABFLOW_ENV'],
  nodeEnv: process.env['NODE_ENV'],
  pgHost: process.env['PGHOST'],
  pgHostAddr: process.env['PGHOSTADDR'],
  pgOptions: process.env['PGOPTIONS'],
});

const client = new pg.Client({ connectionString: databaseUrl, application_name: 'labflow-seed' });
await client.connect();
try {
  const marker = await client.query<{ config: string[] | null }>(MARKER_QUERY);
  assertLocalMarker(markerFromConfig(marker.rows[0]?.config));

  let added = 0;
  for (const tenant of SEED_TENANTS) {
    // FORCE RLS applies to the owner too, so each lab is written in its own context.
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant.id]);
    const r = await client.query(
      `INSERT INTO app.tenants (id, slug, name, status) VALUES ($1, $2, $3, 'active')
       ON CONFLICT (id) DO NOTHING`,
      [tenant.id, tenant.slug, tenant.name],
    );
    await client.query('COMMIT');
    added += r.rowCount ?? 0;
  }
  process.stdout.write(
    `Seed done: ${String(added)} synthetic labs added, ${String(SEED_TENANTS.length - added)} already there.\n`,
  );
} finally {
  await client.end();
}
