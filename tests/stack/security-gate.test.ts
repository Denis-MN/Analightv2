// The Security review gate (D-74, security/09 D4 and D5) must flag every
// security-sensitive path and leave ordinary UI and docs changes alone.
// It must also stay a pull_request workflow, never pull_request_target.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file: string): string => readFileSync(path.join(root, file), 'utf8');

interface Workflow {
  on: Record<string, unknown>;
  jobs: Record<string, { steps: { run?: string }[] }>;
}

const gate = parse(read('.github/workflows/security-gate.yml')) as Workflow;
const script = Object.values(gate.jobs)
  .flatMap((j) => j.steps)
  .map((s) => s.run ?? '')
  .join('\n');

// The case patterns between `case "$f" in` and `sensitive="$sensitive $f"`.
const caseBlock = /case "\$f" in\s*([\s\S]*?)\)\s*\n\s*sensitive=/.exec(script)?.[1] ?? '';
const patterns = caseBlock
  .replace(/\\\n/g, '')
  .split('|')
  .map((p) => p.trim())
  .filter(Boolean);

// Shell case semantics: * matches anything, "/" included.
const toRegex = (p: string): RegExp =>
  new RegExp(`^${p.replace(/[.+?^${}()[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
const flagged = (file: string): boolean => patterns.some((p) => toRegex(p).test(file));

describe('security review gate', () => {
  it('parses its path list', () => {
    expect(patterns.length).toBeGreaterThan(10);
  });

  it.each([
    'packages/db/migrations/0001_memberships.sql',
    'packages/db/src/tenant/with-tenant.ts',
    'packages/config/eslint.config.js',
    'eslint.config.js',
    'apps/api/src/modules/auth/login.ts',
    'apps/api/src/tenancy/guard.ts',
    'apps/api/src/infra/storage/s3.ts',
    'apps/api/src/modules/files/download.ts',
    'apps/api/src/modules/billing/invoices.ts',
    'apps/worker/src/jobs/run.ts',
    'docker/postgres/provision/roles.psql',
    'docker-compose.yml',
    '.env.example',
    'scripts/db-reset.sh',
    '.github/workflows/ci.yml',
    '.github/CODEOWNERS',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'package.json',
    'CLAUDE.md',
  ])('flags %s', (file) => {
    expect(flagged(file)).toBe(true);
  });

  it.each([
    'apps/web/src/routes/lab-picker.tsx',
    'packages/tokens/src/index.ts',
    'packages/pdf/src/index.ts',
    'README.md',
    'tests/e2e/README.md',
  ])('does not flag %s', (file) => {
    expect(flagged(file)).toBe(false);
  });

  it('never runs on pull_request_target', () => {
    for (const file of ['security-gate.yml', 'ci.yml', 'codeql.yml']) {
      const wf = parse(read(`.github/workflows/${file}`)) as Workflow;
      expect(Object.keys(wf.on), file).not.toContain('pull_request_target');
    }
  });

  it('checks out no code', () => {
    expect(read('.github/workflows/security-gate.yml')).not.toMatch(/actions\/checkout/);
  });

  it('lists the same top-level areas in CODEOWNERS', () => {
    const owners = read('.github/CODEOWNERS')
      .split('\n')
      .filter((l) => l.startsWith('/'))
      .map((l) =>
        l
          .split(/\s+/)[0]
          ?.replace(/^\//, '')
          .replace(/\*\*\//g, '')
          .replace(/\/$/, '/x'),
      );
    for (const entry of owners) {
      const sample = (entry ?? '').replace(/\*/g, '');
      expect(
        flagged(
          sample.startsWith('apps/api/') ? sample.replace('apps/api/', 'apps/api/src/') : sample,
        ),
        entry,
      ).toBe(true);
    }
  });
});
