// Forward-only SQL migration runner (P0-03, doc 03 section 7).
//
// Why not drizzle-kit's migrator: it runs CREATE SCHEMA IF NOT EXISTS, which
// needs CREATE on the database. labflow_owner deliberately has none (SEC-C-05).
// This runner only needs the platform schema, which labflow_owner owns.
//
// Rules it enforces:
//   * Runs as labflow_owner only. Never as a superuser or the app role.
//   * Files are packages/db/migrations/NNNN_name.sql, applied in name order.
//   * An applied file must never change. Its SHA-256 is checked on every run.
//   * All pending files apply in one transaction under an advisory lock.
//   * A file may not run its own transaction control (BEGIN, COMMIT and the
//     rest), which would break that single transaction (SEC-C-15).
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { assertVerifiedTls } from './tls.js';

export const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;
export const MIGRATION_ROLE = 'labflow_owner';

// Any fixed number works. It stops two runners applying the same files at once.
const LOCK_KEY = 7_202_603;

export interface MigrationFile {
  name: string;
  sql: string;
  sha256: string;
}

export interface MigrationResult {
  applied: string[];
  alreadyApplied: string[];
}

export class MigrationError extends Error {
  override readonly name = 'MigrationError';
}

const TRANSACTION_CONTROL =
  /^(begin|commit|end|rollback|abort|start\s+transaction|savepoint|release|prepare\s+transaction|set\s+(session\s+)?transaction|set\s+session\s+characteristics)\b/i;

/**
 * Blanks out comments, quoted strings, quoted identifiers and dollar-quoted
 * bodies, keeping semicolons only where they end a statement.
 */
export function stripSqlNoise(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const rest = source.slice(i);
    if (rest.startsWith('--')) {
      const end = source.indexOf('\n', i);
      i = end === -1 ? source.length : end;
      continue;
    }
    if (rest.startsWith('/*')) {
      let depth = 0;
      let j = i;
      while (j < source.length) {
        if (source.startsWith('/*', j)) {
          depth++;
          j += 2;
        } else if (source.startsWith('*/', j)) {
          depth--;
          j += 2;
          if (depth === 0) break;
        } else j++;
      }
      out += ' ';
      i = j;
      continue;
    }
    const dollar = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest);
    if (dollar) {
      const tag = dollar[0];
      const end = source.indexOf(tag, i + tag.length);
      out += ' ';
      i = end === -1 ? source.length : end + tag.length;
      continue;
    }
    const ch = source.charAt(i);
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < source.length) {
        if (source.charAt(j) === ch) {
          if (source.charAt(j + 1) === ch) {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      out += ' ';
      i = j + 1;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** The first statement in a file that is transaction control, or null. */
export function findTransactionControl(source: string): string | null {
  for (const statement of stripSqlNoise(source).split(';')) {
    const text = statement.trim();
    if (TRANSACTION_CONTROL.test(text)) return text.split(/\s+/).slice(0, 2).join(' ');
  }
  return null;
}

export async function loadMigrations(dir: string): Promise<MigrationFile[]> {
  const entries = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const files: MigrationFile[] = [];
  for (const name of entries) {
    if (!MIGRATION_FILE.test(name)) {
      throw new MigrationError(`Bad migration file name "${name}". Use NNNN_lower_snake.sql`);
    }
    const sql = await readFile(path.join(dir, name), 'utf8');
    const control = findTransactionControl(sql);
    if (control !== null) {
      throw new MigrationError(
        `Migration ${name} runs its own transaction control ("${control}"). The runner wraps every file in one transaction`,
      );
    }
    files.push({ name, sql, sha256: createHash('sha256').update(sql).digest('hex') });
  }
  const prefixes = files.map((f) => f.name.slice(0, 4));
  if (new Set(prefixes).size !== prefixes.length) {
    throw new MigrationError('Two migration files share a number');
  }
  return files;
}

export async function migrate(connectionString: string, dir: string): Promise<MigrationResult> {
  assertVerifiedTls(connectionString);
  const files = await loadMigrations(dir);
  const client = new pg.Client({ connectionString, application_name: 'labflow-migrate' });
  await client.connect();
  try {
    const who = await client.query<{ user: string; superuser: string }>(
      "SELECT current_user AS user, current_setting('is_superuser') AS superuser",
    );
    const row = who.rows[0];
    if (row?.user !== MIGRATION_ROLE || row.superuser !== 'off') {
      throw new MigrationError(
        `Migrations run as ${MIGRATION_ROLE} only, not "${row?.user ?? 'unknown'}"`,
      );
    }

    await client.query('BEGIN');
    try {
      await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
      await client.query(
        `CREATE TABLE IF NOT EXISTS platform.schema_migrations (
           name text PRIMARY KEY,
           sha256 text NOT NULL,
           applied_at timestamptz NOT NULL DEFAULT now()
         )`,
      );
      const done = await client.query<{ name: string; sha256: string }>(
        'SELECT name, sha256 FROM platform.schema_migrations ORDER BY name',
      );
      const known = new Map(done.rows.map((r) => [r.name, r.sha256]));
      const onDisk = new Set(files.map((f) => f.name));

      for (const name of known.keys()) {
        if (!onDisk.has(name)) {
          throw new MigrationError(`Applied migration ${name} is missing from disk`);
        }
      }

      const lastApplied = [...known.keys()].sort().at(-1) ?? '';
      const result: MigrationResult = { applied: [], alreadyApplied: [] };
      for (const file of files) {
        const appliedSha = known.get(file.name);
        if (appliedSha !== undefined) {
          if (appliedSha !== file.sha256) {
            throw new MigrationError(
              `Migration ${file.name} changed after it was applied. Add a new migration instead`,
            );
          }
          result.alreadyApplied.push(file.name);
          continue;
        }
        if (file.name < lastApplied) {
          throw new MigrationError(`Migration ${file.name} is older than one already applied`);
        }
        await client.query(file.sql);
        await client.query(
          'INSERT INTO platform.schema_migrations (name, sha256) VALUES ($1, $2)',
          [file.name, file.sha256],
        );
        result.applied.push(file.name);
      }
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  } finally {
    await client.end();
  }
}
