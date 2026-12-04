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
  ])('blocks %s in application code', async (line) => {
    const ids = await ruleIds(`${line}\nexport const x = 1;\n`, apiFile);
    expect(ids).toContain('no-restricted-imports');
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
