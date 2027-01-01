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
    'packages/config/eslint.shared.js',
    'eslint.config.js',
    'apps/api/src/modules/auth/login.ts',
    'apps/api/src/tenancy/guard.ts',
    'apps/api/src/infra/storage/s3.ts',
    'apps/api/src/modules/files/download.ts',
    'apps/api/src/modules/billing/invoices.ts',
    'apps/worker/src/jobs/run.ts',
    'docker/postgres/provision/roles.psql',
    'docker-compose.yml',
    'docker-compose.prod.yml',
    'docker/Dockerfile',
    'docker/prod/initdb/01-provision.sh',
    '.dockerignore',
    'scripts/prod.mjs',
    'tools/migration/src/rules.ts',
    // security/73
    'apps/web/src/features/auth/lock-screen.tsx',
    'apps/web/src/shared/lib/session.ts',
    'apps/web/src/shared/lib/idle.ts',
    'apps/web/src/shared/lib/step-up.ts',
    'apps/api/src/identity/auth.ts',
    'playwright.config.ts',
    'tests/e2e/smoke.spec.ts',
    'tests/prod/stack.test.ts',
    '.env.example',
    'scripts/db-reset.sh',
    '.github/workflows/ci.yml',
    '.github/CODEOWNERS',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'package.json',
    'CLAUDE.md',
    // SEC-C-10
    'tests/e2e/README.md',
    'tests/stack/compose.test.ts',
    'packages/db/test/isolation/suite.ts',
    'packages/pdf/test/render.test.ts',
    'vitest.config.ts',
    'vitest.db.config.ts',
    'turbo.json',
    'tsconfig.json',
    'apps/api/src/modules/permissions/check.ts',
    'apps/api/src/modules/reports/export.ts',
    'packages/contracts/src/patients.ts',
    'apps/web/package.json',
    'packages/tokens/package.json',
    // SEC-C-19
    'packages/db/tsconfig.json',
    'packages/config/tsconfig.base.json',
    'packages/tokens/tsconfig.build.json',
    'apps/web/tsconfig.json',
    'apps/web/tsconfig.build.json',
  ])('flags %s', (file) => {
    expect(flagged(file)).toBe(true);
  });

  it.each([
    'apps/web/src/routes/lab-picker.tsx',
    'apps/web/src/features/patients/patient-page.tsx',
    'apps/web/src/shared/lib/labels.ts',
    'packages/tokens/src/index.ts',
    'packages/pdf/src/index.ts',
    'README.md',
    'apps/web/src/components/Banner.tsx',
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
