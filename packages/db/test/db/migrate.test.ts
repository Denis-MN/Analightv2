// Migration runner rules (P0-03, doc 03 section 7, SEC-C-05).
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadMigrations, migrate, MigrationError } from '../../src/client/migrate.js';
import { appUrl, ownerUrl } from './helpers.js';

const realDir = fileURLToPath(new URL('../../migrations', import.meta.url));
const temps: string[] = [];

async function tempDir(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'labflow-migrations-'));
  temps.push(dir);
  for (const [name, body] of Object.entries(files)) await writeFile(path.join(dir, name), body);
  return dir;
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('loading migration files', () => {
  it('loads the real migrations in order', async () => {
    const files = await loadMigrations(realDir);
    expect(files[0]?.name).toBe('0000_foundations.sql');
    expect(files.map((f) => f.name)).toEqual([...files.map((f) => f.name)].sort());
  });

  it.each(['1_bad.sql', '0001-Bad.sql', '0001_Bad.sql'])('rejects the name %s', async (name) => {
    const dir = await tempDir({ [name]: 'SELECT 1;' });
    await expect(loadMigrations(dir)).rejects.toBeInstanceOf(MigrationError);
  });

  it('rejects a file that runs its own COMMIT (SEC-C-15)', async () => {
    const dir = await tempDir({ '0001_a.sql': 'CREATE TABLE app.zz (id int);\nCOMMIT;' });
    await expect(loadMigrations(dir)).rejects.toThrow('runs its own transaction control');
  });

  it('rejects two files with the same number', async () => {
    const dir = await tempDir({ '0001_a.sql': 'SELECT 1;', '0001_b.sql': 'SELECT 1;' });
    await expect(loadMigrations(dir)).rejects.toThrow('share a number');
  });
});

describe('applying migrations to labflow_test', () => {
  it('is a no-op when everything is applied', async () => {
    const result = await migrate(ownerUrl(), realDir);
    expect(result.applied).toEqual([]);
    expect(result.alreadyApplied).toContain('0000_foundations.sql');
  });

  it('refuses to run as the app role', async () => {
    await expect(migrate(appUrl(), realDir)).rejects.toThrow('run as labflow_owner only');
  });

  it('refuses when an applied migration was edited', async () => {
    // Copy every real file so only the edit differs, then change the first one.
    const files: Record<string, string> = {};
    for (const f of await loadMigrations(realDir)) {
      files[f.name] = await readFile(path.join(realDir, f.name), 'utf8');
    }
    files['0000_foundations.sql'] = `${files['0000_foundations.sql'] ?? ''}\n-- edited\n`;
    const dir = await tempDir(files);
    await expect(migrate(ownerUrl(), dir)).rejects.toThrow('changed after it was applied');
  });

  it('refuses when an applied migration is missing', async () => {
    const dir = await tempDir({});
    await expect(migrate(ownerUrl(), dir)).rejects.toThrow('missing from disk');
  });
});
