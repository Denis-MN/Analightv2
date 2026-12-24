// Asks the database who we are (P0-10b, SEC-C-46). The config checks the name in
// the connection string, but a pooler alias or a typo there could still open a
// connection as another role. Called at start-up; a wrong answer stops the process.
import type { Pool } from 'pg';

export class LoginError extends Error {
  override readonly name = 'LoginError';
}

interface Expected {
  readonly role: 'labflow_app' | 'labflow_jobs';
  /** Schemas this role must not be able to use. */
  readonly closed: readonly string[];
}
const EXPECTED = {
  app: { role: 'labflow_app', closed: ['pgboss', 'jobs'] },
  jobs: { role: 'labflow_jobs', closed: ['app', 'audit', 'identity'] },
} as const satisfies Record<string, Expected>;

export async function verifyLogin(pool: Pool, login: keyof typeof EXPECTED): Promise<void> {
  const { role, closed }: Expected = EXPECTED[login];
  const { rows } = await pool.query<{ role: string; login: string; open: number }>(
    `SELECT current_user AS role, session_user AS login,
            (SELECT count(*)::int FROM pg_catalog.pg_namespace n
              WHERE n.nspname = ANY($1)
                AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')) AS open`,
    [closed],
  );
  const found = rows[0];
  if (found?.role !== role || found.login !== role) {
    throw new LoginError(`the database login must be ${role}`);
  }
  if (found.open !== 0) {
    throw new LoginError(`${role} can use a schema it must not`);
  }
}
