// Connections for the database tests (P0-03). They run against labflow_test
// only, because they create and drop tables. `pnpm test:db` resets it first.
import pg from 'pg';

function testUrl(
  key: 'DATABASE_TEST_OWNER_URL' | 'DATABASE_TEST_URL' | 'JOBS_DATABASE_TEST_URL',
): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  const url = new URL(value);
  if (url.pathname !== '/labflow_test') {
    throw new Error(`${key} must point at labflow_test, not ${url.pathname}`);
  }
  return value;
}

export const ownerUrl = (): string => testUrl('DATABASE_TEST_OWNER_URL');
export const appUrl = (): string => testUrl('DATABASE_TEST_URL');
export const jobsUrl = (): string => testUrl('JOBS_DATABASE_TEST_URL');

export async function connect(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url, application_name: 'labflow-test' });
  await client.connect();
  return client;
}

/** Runs fn inside a transaction that is always rolled back. DDL included. */
export async function inRollback<T>(client: pg.Client, fn: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    return await fn();
  } finally {
    await client.query('ROLLBACK');
  }
}

/** SQL for a tenant table that follows every rule. */
export function goodTenantTable(name: string): string {
  return `CREATE TABLE app.${name} (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL REFERENCES app.tenants (id),
      label text NOT NULL DEFAULT 'synthetic',
      CONSTRAINT ${name}_tenant_id_id_key UNIQUE (tenant_id, id)
    );
    SELECT platform.apply_tenant_rls('app.${name}');`;
}

/** Creates a tenant as the owner. FORCE RLS applies to the owner too. */
export async function createTenant(owner: pg.Client, id: string, slug: string): Promise<void> {
  await owner.query('BEGIN');
  try {
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [id]);
    await owner.query(
      "INSERT INTO app.tenants (id, slug, name, status) VALUES ($1, $2, $3, 'active')",
      [id, slug, `Synthetic ${slug}`],
    );
    await owner.query('COMMIT');
  } catch (error) {
    await owner.query('ROLLBACK');
    throw error;
  }
}

export function pgCode(error: unknown): string | undefined {
  // Drizzle wraps the driver error, so look through the cause chain.
  for (let e: unknown = error, depth = 0; e && depth < 5; depth++) {
    if (typeof e !== 'object') return undefined;
    if ('code' in e && typeof e.code === 'string') return e.code;
    e = 'cause' in e ? e.cause : undefined;
  }
  return undefined;
}
