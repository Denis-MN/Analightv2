// Proves the tenancy and safety lint rules fire (P0-01, NFR-07, SEC-B-20).
// If one of these tests fails, a rule was weakened. Don't change the test to pass.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// Fixtures are in-memory files, so type-aware parsing is turned off here.
// The rules under test are syntax rules and don't need type information.
const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfig: tseslint.configs.disableTypeChecked,
});

async function ruleIds(code: string, file: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: path.join(repoRoot, file) });
  const messages = result?.messages ?? [];
  const fatal = messages.find((m) => m.fatal);
  if (fatal) throw new Error(`Fixture did not parse: ${fatal.message}`);
  return messages.map((m) => m.ruleId ?? 'unknown');
}

const apiFile = 'apps/api/src/__lint_fixture__.ts';
const webFile = 'apps/web/src/__lint_fixture__.tsx';

describe('no raw database pool outside withTenant()', () => {
  it.each([
    "import { Pool } from 'pg';",
    "import postgres from 'postgres';",
    "import { drizzle } from 'drizzle-orm/node-postgres';",
    "import { pool } from '@labflow/db/pool';",
    "import { pool } from '../../packages/db/src/client/pool';",
    "import { pool } from '@labflow/db/src/client/pool.js';",
    // SEC-C-01: subpaths and other drivers.
    "import Client from 'pg/lib/client.js';",
    "import Cursor from 'pg-cursor';",
    "import Native from 'pg-native';",
    "import { Kysely } from 'kysely';",
    "import { neon } from '@neondatabase/serverless';",
    "import { drizzle } from 'drizzle-orm/pg-proxy';",
    "import { drizzle } from 'drizzle-orm/neon-http';",
    "import { PGlite } from '@electric-sql/pglite';",
    "export { Pool } from 'pg';",
  ])('blocks %s in application code', async (line) => {
    const ids = await ruleIds(`${line}\nexport const x = 1;\n`, apiFile);
    expect(ids).toContain('no-restricted-imports');
  });

  it.each([
    "export const load = () => import('pg');",
    "export const load = () => import('pg/lib/client.js');",
    "export const load = () => import('drizzle-orm/node-postgres');",
    "export const load = () => import('@labflow/db/pool');",
    "const pg = require('pg');\nexport default pg;",
    "const k = require('kysely');\nexport default k;",
    "import pg = require('pg');\nexport default pg;",
  ])('blocks the dynamic or CommonJS form: %s', async (code) => {
    const ids = await ruleIds(`${code}\n`, apiFile);
    expect(ids).toContain('no-restricted-syntax');
  });

  it.each([
    'export const load = (name: string) => import(name);',
    'export const load = (name: string) => import(`${name}`);',
    'export const load = (name: string): unknown => require(name);',
    "import { createRequire } from 'node:module';\nexport const r = createRequire(import.meta.url);",
  ])('blocks loading a module by a computed name: %s', async (code) => {
    const ids = await ruleIds(`${code}\n`, apiFile);
    expect(ids).toContain('no-restricted-syntax');
  });

  it.each([
    "import { sql } from 'drizzle-orm';\nexport const q = sql`SELECT 1`;",
    "export const load = () => import('./routes.js');",
    "import { createDatabase } from '@labflow/db';\nexport const make = createDatabase;",
  ])('allows ordinary code: %s', async (code) => {
    const ids = await ruleIds(`${code}\n`, apiFile);
    expect(ids).not.toContain('no-restricted-imports');
    expect(ids).not.toContain('no-restricted-syntax');
  });

  it.each([
    "// eslint-disable-next-line no-restricted-imports\nimport { Pool } from 'pg';",
    "/* eslint-disable */\nimport { Pool } from 'pg';",
    "/* eslint no-restricted-imports: off */\nimport { Pool } from 'pg';",
  ])('ignores comments that try to switch the rule off: %s', async (code) => {
    const ids = await ruleIds(`${code}\nexport const x = Pool;\n`, apiFile);
    expect(ids).toContain('no-restricted-imports');
  });

  it('allows the raw driver in the db package tests', async () => {
    const ids = await ruleIds(
      "import pg from 'pg';\nexport const make = (): pg.Client => new pg.Client();\n",
      'packages/db/test/db/__lint_fixture__.ts',
    );
    expect(ids).not.toContain('no-restricted-imports');
  });

  it('allows the raw pool inside packages/db/src/tenant', async () => {
    const ids = await ruleIds(
      "import { Pool } from 'pg';\nexport const make = (): Pool => new Pool();\n",
      'packages/db/src/tenant/__lint_fixture__.ts',
    );
    expect(ids).not.toContain('no-restricted-imports');
  });

  it('allows the raw pool inside packages/db/src/client', async () => {
    const ids = await ruleIds(
      "import { Pool } from 'pg';\nexport const make = (): Pool => new Pool();\n",
      'packages/db/src/client/__lint_fixture__.ts',
    );
    expect(ids).not.toContain('no-restricted-imports');
  });
});

describe('no user text rendered as HTML', () => {
  it('blocks dangerouslySetInnerHTML in JSX', async () => {
    const ids = await ruleIds(
      'export const C = (p: { t: string }) => <div dangerouslySetInnerHTML={{ __html: p.t }} />;\n',
      webFile,
    );
    expect(ids).toContain('no-restricted-syntax');
  });

  it('blocks dangerouslySetInnerHTML passed as a props object', async () => {
    const ids = await ruleIds(
      'export const props = (t: string) => ({ dangerouslySetInnerHTML: { __html: t } });\n',
      webFile,
    );
    expect(ids).toContain('no-restricted-syntax');
  });

  it.each([
    'export const f = (el: HTMLElement, t: string): void => { el.innerHTML = t; };',
    'export const f = (el: HTMLElement, t: string): void => { el.outerHTML = t; };',
    "export const f = (el: HTMLElement, t: string): void => { el.insertAdjacentHTML('beforeend', t); };",
    'export const f = (t: string): void => { document.write(t); };',
    'export const f = (t: string): void => { document.writeln(t); };',
    'export const f = (el: HTMLIFrameElement, t: string): void => { el.srcdoc = t; };',
    'export const f = (r: Range, t: string): DocumentFragment => r.createContextualFragment(t);',
    'export const f = (el: Element, t: string): void => { el.setHTMLUnsafe(t); };',
    'export const f = (t: string): Document => Document.parseHTMLUnsafe(t);',
    'export const C = (p: { t: string }) => <iframe srcDoc={p.t} />;',
    'export const props = (t: string) => ({ srcdoc: t });',
  ])('blocks raw HTML writes: %s', async (code) => {
    const ids = await ruleIds(`${code}\n`, webFile);
    expect(ids).toContain('no-restricted-syntax');
  });

  it('allows escaped text rendering', async () => {
    const ids = await ruleIds(
      'export const C = (p: { t: string }) => <div>{p.t}</div>;\n',
      webFile,
    );
    expect(ids).not.toContain('no-restricted-syntax');
  });
});

describe('no eval in any form (SEC-C-03)', () => {
  it.each([
    'export const f = (t: string): unknown => eval(t);',
    'export const f = (t: string): unknown => window.eval(t);',
    'export const f = (t: string): unknown => globalThis.eval(t);',
    'export const f = (t: string): unknown => new Function(t);',
    'export const f = (t: string): unknown => Function(t);',
    "export const f = (): unknown => setTimeout('run()', 0);",
  ])('blocks %s', async (code) => {
    const ids = await ruleIds(`${code}\n`, webFile);
    const banned = ['no-eval', 'no-new-func', 'no-implied-eval', 'no-restricted-syntax'];
    expect(ids.some((id) => banned.includes(id))).toBe(true);
  });
});

describe('only withTenant touches the tenant context (SEC-C-09)', () => {
  it.each([
    "import { sql } from 'drizzle-orm';\nexport const q = (id: string) => sql`SELECT set_config('app.tenant_id', ${id}, true)`;",
    "import { sql } from 'drizzle-orm';\nexport const q = sql`SET LOCAL app.tenant_id = 'x'`;",
    "export const key = 'app.tenant_id';",
    "export const key = 'app.user_id';",
    "export const off = 'SET row_security = off';",
    "import { sql } from 'drizzle-orm';\nexport const q = sql`COMMIT`;",
    "import { sql } from 'drizzle-orm';\nexport const q = sql`begin`;",
    "import { sql } from 'drizzle-orm';\nexport const q = sql`ROLLBACK`;",
    "import { sql } from 'drizzle-orm';\nexport const q = sql`SAVEPOINT a`;",
    "import { sql } from 'drizzle-orm';\nexport const q = sql`SET ROLE labflow_owner`;",
    "import { sql } from 'drizzle-orm';\nexport const q = sql`RESET ALL`;",
    "import { sql } from 'drizzle-orm';\nexport const q = (t: string) => sql.raw(t);",
  ])('blocks %s in application code', async (code) => {
    const ids = await ruleIds(`${code}\n`, apiFile);
    expect(ids).toContain('no-restricted-syntax');
  });

  it('allows the context inside packages/db/src/tenant', async () => {
    const ids = await ruleIds(
      "import { sql } from 'drizzle-orm';\nexport const q = (id: string) => sql`SELECT set_config('app.tenant_id', ${id}, true)`;\n",
      'packages/db/src/tenant/__lint_fixture__.ts',
    );
    expect(ids).not.toContain('no-restricted-syntax');
  });

  it('still blocks raw HTML inside the db internals', async () => {
    const ids = await ruleIds(
      'export const f = (t: string): unknown => eval(t);\n',
      'packages/db/src/tenant/__lint_fixture__.ts',
    );
    expect(ids.some((id) => ['no-eval', 'no-restricted-syntax'].includes(id))).toBe(true);
  });

  it('allows ordinary queries', async () => {
    const ids = await ruleIds(
      "import { sql } from 'drizzle-orm';\nexport const q = (id: string) => sql`SELECT id FROM app.patients WHERE id = ${id}`;\nexport const msg = 'Saved. Committed to the record.';\n",
      apiFile,
    );
    expect(ids).not.toContain('no-restricted-syntax');
  });
});

describe('worker-only modules (P0-10a, security/21 Q6)', () => {
  const uses = [
    "import { createWorkerDatabase } from '@labflow/db/worker';\nexport const x = createWorkerDatabase;",
    "import { PgBoss } from 'pg-boss';\nexport const x = PgBoss;",
    "export { createQueueConnection } from '@labflow/db/worker';",
  ];
  const dynamic = [
    "export const load = () => import('@labflow/db/worker');",
    "export const load = () => import('pg-boss');",
    "const b = require('pg-boss');\nexport default b;",
  ];

  it.each(uses)('blocks in the API: %s', async (code) => {
    expect(await ruleIds(`${code}\n`, apiFile)).toContain('no-restricted-imports');
  });

  it('blocks a relative path to the worker entry', async () => {
    const code = "import * as w from '../../../packages/db/src/worker.js';\nexport const x = w;\n";
    expect(await ruleIds(code, apiFile)).toContain('no-restricted-imports');
  });

  it.each(dynamic)('blocks the dynamic or CommonJS form in the API: %s', async (code) => {
    expect(await ruleIds(`${code}\n`, apiFile)).toContain('no-restricted-syntax');
  });

  it.each([...uses, ...dynamic])('allows in the worker: %s', async (code) => {
    const ids = await ruleIds(`${code}\n`, 'apps/worker/src/__lint_fixture__.ts');
    expect(ids).not.toContain('no-restricted-imports');
    expect(ids).not.toContain('no-restricted-syntax');
  });

  it('still blocks a raw driver, the tenant context and raw HTML in the worker', async () => {
    const file = 'apps/worker/src/__lint_fixture__.ts';
    expect(await ruleIds("import pg from 'pg';\nexport const x = pg;\n", file)).toContain(
      'no-restricted-imports',
    );
    expect(await ruleIds("export const x = 'app.tenant_id';\n", file)).toContain(
      'no-restricted-syntax',
    );
    expect(await ruleIds("export const load = () => import('pg');\n", file)).toContain(
      'no-restricted-syntax',
    );
  });
});
