// What is, and isn't, in the production images (P0-13, NFR-07, SEC-C-44).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { inImage, inspect, root } from './stack.js';

const APP = 'labflow-app:local';
const WEB = 'labflow-web:local';

describe('the app image', () => {
  let files: string[];
  /** Ours, not the packages'. */
  let own: string[];
  beforeAll(() => {
    files = inImage(APP, 'find', ['/app', '-type', 'f', '-o', '-type', 'l'])
      .split('\n')
      .filter(Boolean);
    own = files.filter((f) => !f.includes('/node_modules/'));
  });

  it('holds what the four commands need', () => {
    for (const file of [
      '/app/apps/api/dist/main.js',
      '/app/apps/api/dist/healthcheck.js',
      '/app/apps/api/assets/breached-passwords.bin',
      '/app/apps/worker/dist/main.js',
      '/app/apps/worker/dist/healthcheck.js',
      '/app/packages/pdf/dist/index.js',
      '/app/packages/pdf/fonts/inter-signs-400-normal.woff',
      '/app/apps/api/dist/platform/first-owners-cli.js',
      '/app/packages/db/dist/client/migrate-cli.js',
      '/app/packages/db/migrations/0000_foundations.sql',
    ]) {
      expect(own).toContain(file);
    }
  });

  it('has nothing that makes test accounts, labs or buckets (SEC-C-44)', () => {
    const bad = own.filter(
      (f) => f.includes('/dev/') || /seed-(cli|people)|seed\/data|local-bucket/.test(f),
    );
    expect(bad).toEqual([]);
  });

  it('has no source, tests, settings or keys', () => {
    const bad = own.filter(
      (f) =>
        (/\.tsx?$/.test(f) && !f.endsWith('.d.ts')) ||
        /\/src\/|\/test\/|\.test\.|\/\.env|\/\.git|\.pem$|\.key$|\/\.prod\//.test(f),
    );
    expect(bad).toEqual([]);
  });

  it('has no dev dependencies and no package manager', () => {
    const packages = inImage(APP, 'ls', ['/app/node_modules/.pnpm']);
    expect(packages).toMatch(/^fastify@/m);
    expect(packages).not.toMatch(/^(typescript|vitest|tsx|eslint|esbuild|vite|react|turbo)@/m);
    const found = inImage(APP, 'sh', [
      '-c',
      'for c in npm npx yarn corepack pnpm; do command -v $c; done; true',
    ]);
    expect(found).toBe('');
  });

  it('runs as an ordinary user who can change none of its files', () => {
    expect(inspect(APP, '.Config.User')).toBe('node');
    // Not owned by that user or its group, and not open to everyone.
    const writable = ['(', '-user', 'node', '-o', '-group', 'node', '-o', '-perm', '-002', ')'];
    expect(inImage(APP, 'find', ['/app', '!', '-type', 'l', ...writable])).toBe('');
    expect(inImage(APP, 'sh', ['-c', 'touch /app/x 2>&1 || true'])).toContain('denied');
  });

  it('carries no settings of its own', () => {
    const names = (inspect(APP, '.Config.Env') as string[]).map((e) => e.split('=')[0]);
    expect(names.sort()).toEqual(['NODE_ENV', 'NODE_VERSION', 'PATH', 'YARN_VERSION']);
    expect(inspect(APP, '.Config.Env')).toContain('NODE_ENV=production');
  });

  it('holds the same migrations as the repository', () => {
    const dir = path.join(root, 'packages/db/migrations');
    const ours = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .map((f) =>
        createHash('sha256')
          .update(readFileSync(path.join(dir, f)))
          .digest('hex'),
      );
    const theirs = inImage(APP, 'sh', ['-c', 'sha256sum /app/packages/db/migrations/*.sql']);
    expect(
      theirs
        .trim()
        .split('\n')
        .map((l) => l.split(' ')[0])
        .sort(),
    ).toEqual(ours.sort());
  });
});

describe('the web image', () => {
  it('serves the built app and nothing else', () => {
    const files = inImage(WEB, 'find', ['/usr/share/nginx/html', '-type', 'f'])
      .split('\n')
      .filter(Boolean)
      .map((f) => f.replace('/usr/share/nginx/html/', ''));
    expect(files).toContain('index.html');
    // Built files, and the brand files by name. A new public file is a choice, not an accident.
    const others = files.filter((f) => !/^(index\.html|assets\/[\w.-]+\.(js|css|woff2?|svg))$/.test(f)); // prettier-ignore
    expect(others.sort()).toEqual([
      'brand/favicon.ico',
      'brand/laki-health-favicon.svg',
      'brand/laki-health-icon-180.png',
      'brand/laki-health-icon-192.png',
      'brand/laki-health-icon-512.png',
      'brand/laki-health-icon-blue.svg',
      'brand/laki-health-logo-horizontal-colour.svg',
      'brand/manifest.json',
    ]);
  });

  it('runs as an ordinary user', () => {
    expect(inspect(WEB, '.Config.User')).toBe('101');
  });
});
