// Seed guard (P0-02, P0-03, NFR-12, D-45, SEC-C-04).
// The seed writes synthetic labs and patients. It must never run against a
// staging, rehearsal or production database (doc 16 section 4).
// "localhost" can still be a remote database (an SSH tunnel, a hosts file
// entry), so the main guard is a positive marker on the database itself.
// Allowed only when all of these hold:
//   1. LABFLOW_ENV is exactly "local"
//   2. NODE_ENV is not "production"
//   3. PGHOST, PGHOSTADDR and PGOPTIONS are not set in the environment
//   4. The URL is postgres:// or postgresql:// with a loopback host
//   5. No host, hostaddr or options in the query string (SEC-C-11)
//   6. The database name is on the allow list (labflow, labflow_test)
//   7. The user name doesn't look like a shared environment (backstop)
//   8. After connecting, the marker stored for the database in the catalog
//      (pg_db_role_setting) reads labflow.environment=local. Only local
//      provisioning sets it. The catalog is read, not current_setting(), so a
//      connection option can't fake it (SEC-C-11).
// Error messages never include the password.

export interface SeedTarget {
  databaseUrl: string | undefined;
  labflowEnv: string | undefined;
  nodeEnv: string | undefined;
  pgHost?: string | undefined;
  pgHostAddr?: string | undefined;
  pgOptions?: string | undefined;
}

export class SeedRefusedError extends Error {
  override readonly name = 'SeedRefusedError';
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export const SEED_DATABASES: ReadonlySet<string> = new Set(['labflow', 'labflow_test']);

export const LOCAL_MARKER = 'local';

const SHARED_ENV_WORDS = /(prod|live|stag|rehears|preview|uat|demo|backup|restore)/i;

function refuse(reason: string): never {
  throw new SeedRefusedError(`Seed refused: ${reason}. The seed runs only on a local database.`);
}

export function assertSeedAllowed(target: SeedTarget): void {
  if (target.labflowEnv !== 'local') {
    refuse('LABFLOW_ENV must be "local"');
  }
  if (target.nodeEnv === 'production') {
    refuse('NODE_ENV is "production"');
  }
  if (target.pgHost || target.pgHostAddr) {
    refuse('PGHOST or PGHOSTADDR is set and could redirect the connection');
  }
  if (target.pgOptions) {
    refuse('PGOPTIONS is set and could change connection settings');
  }
  if (!target.databaseUrl) {
    refuse('DATABASE_OWNER_URL is not set');
  }

  let url: URL;
  try {
    url = new URL(target.databaseUrl);
  } catch {
    refuse('DATABASE_OWNER_URL is not a valid URL');
  }

  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    refuse('DATABASE_OWNER_URL is not a postgres URL');
  }
  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    refuse(`host "${url.hostname}" is not localhost`);
  }
  for (const key of url.searchParams.keys()) {
    const lower = key.toLowerCase();
    if (lower === 'host' || lower === 'hostaddr') {
      refuse(`the URL overrides the host with "${key}"`);
    }
    if (lower === 'options') {
      refuse('the URL sets connection options');
    }
  }

  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!database) {
    refuse('the URL names no database');
  }
  if (!SEED_DATABASES.has(database)) {
    refuse(`database "${database}" is not one of ${[...SEED_DATABASES].join(', ')}`);
  }
  if (SHARED_ENV_WORDS.test(decodeURIComponent(url.username))) {
    refuse('the user name looks like a shared environment');
  }
}

/** SQL that reads the database-level settings from the catalog. */
export const MARKER_QUERY = `SELECT s.setconfig AS config
  FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase
 WHERE d.datname = current_database() AND s.setrole = 0`;

/** Picks labflow.environment out of a pg_db_role_setting config array. */
export function markerFromConfig(config: readonly string[] | null | undefined): string | null {
  const prefix = 'labflow.environment=';
  const entry = config?.find((c) => c.startsWith(prefix));
  return entry === undefined ? null : entry.slice(prefix.length);
}

/** Second step, after connecting: the database must carry the local marker. */
export function assertLocalMarker(marker: string | null | undefined): void {
  if (marker !== LOCAL_MARKER) {
    refuse(`the database is not marked local (labflow.environment is "${marker ?? ''}")`);
  }
}
