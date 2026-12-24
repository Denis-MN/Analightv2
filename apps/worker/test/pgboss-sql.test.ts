// Migration 0006 is pg-boss's own SQL and nothing else (P0-10a, security/21 Q3).
// So a reviewer can trust the file by reading its header, and an upgrade that
// changes the tables can't slip in without a new migration.
import { readFileSync } from 'node:fs';
import { getConstructionPlans } from 'pg-boss';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(
  new URL('../../../packages/db/migrations/0006_pgboss.sql', import.meta.url),
  'utf8',
);
const RULE = /^-- -+ pg-boss 12\.43\.0$/m;

// Our runner wraps every file in one transaction under its own lock (SEC-C-15).
const TAKEN_OUT = [
  /^\s*BEGIN;$/,
  /^\s*COMMIT;$/,
  /^\s*SET LOCAL (lock_timeout|idle_in_transaction_session_timeout) = \d+;$/,
  /^\s*SELECT pg_advisory_xact_lock\(/,
];

describe('0006_pgboss.sql', () => {
  const [header = '', body = ''] = migration.split(RULE);

  it('has only comments above the line', () => {
    expect(header.split('\n').filter((l) => l !== '' && !l.startsWith('--'))).toEqual([]);
  });

  it("equals the installed package's install SQL, less five transaction lines", () => {
    const printed = getConstructionPlans('pgboss', { createSchema: false }).split('\n');
    const kept = printed.filter((line) => !TAKEN_OUT.some((r) => r.test(line)));
    expect(printed.length - kept.length).toBe(5);
    expect(body.trim()).toBe(kept.join('\n').trim());
  });

  it('is the version the worker is pinned to', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { dependencies: Record<string, string> };
    expect(manifest.dependencies['pg-boss']).toBe('12.43.0');
  });
});
