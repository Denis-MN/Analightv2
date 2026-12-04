// Seed guard (P0-02, NFR-12, D-45).
// The seed writes synthetic labs and patients. It must never run against a
// staging, rehearsal or production database (doc 16 section 4).
// Allowed only when all of these hold:
//   1. LABFLOW_ENV is exactly "local"
//   2. NODE_ENV is not "production"
//   3. The URL is postgres:// or postgresql:// with a loopback host
//   4. No host or hostaddr override in the query string
//   5. Neither the database name nor the user name looks like a shared environment
// Error messages never include the password.

export interface SeedTarget {
  databaseUrl: string | undefined;
  labflowEnv: string | undefined;
  nodeEnv: string | undefined;
}

export class SeedRefusedError extends Error {
  override readonly name = 'SeedRefusedError';
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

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
    if (key.toLowerCase() === 'host' || key.toLowerCase() === 'hostaddr') {
      refuse(`the URL overrides the host with "${key}"`);
    }
  }

  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!database) {
    refuse('the URL names no database');
  }
  if (SHARED_ENV_WORDS.test(database)) {
    refuse(`database name "${database}" looks like a shared environment`);
  }
  if (SHARED_ENV_WORDS.test(decodeURIComponent(url.username))) {
    refuse('the user name looks like a shared environment');
  }
}
