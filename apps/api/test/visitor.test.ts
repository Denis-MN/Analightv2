// withVisitor() works in a lab with nobody signed in. Security allows it for the link to a
// provider's invoice and nothing else (security/50, security/63, P1-13e).
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '../../..');
const ALLOWED = [
  'apps/api/src/routes/provider-link.ts',
  // Where it is made.
  'packages/db/src/tenant/with-tenant.ts',
];

/** Every source file of every app and package, without comments. */
function* sources(dir: string): Generator<readonly [file: string, code: string]> {
  for (const at of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, at.name);
    if (at.isDirectory()) {
      if (!['node_modules', 'dist', 'test'].includes(at.name)) yield* sources(path);
    } else if (/\.[cm]?[jt]sx?$/.test(at.name)) {
      const code = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      yield [relative(ROOT, path), code];
    }
  }
}

it('only the page of a provider invoice link works without a user', () => {
  const files = ['apps', 'packages', 'scripts', 'tools'].flatMap((d) => [
    ...sources(join(ROOT, d)),
  ]);
  expect(files.length).toBeGreaterThan(200);
  const users = files.filter(([, code]) => code.includes('withVisitor')).map(([file]) => file);
  expect(users.sort()).toEqual(ALLOWED);
});
