// Local only. Starts the API, the picture service, the worker and the web app with the settings from
// .env.example, overridden by .env, and a login service admin token made on the
// spot. So a fresh clone needs no editing.
//   pnpm dev            API on :3000, worker, web on :5173
//   pnpm dev:built      the same, with the built web app and its real CSP
//   pnpm seed:people    adds the test people (see apps/api/src/dev)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { runTogether } from './run-together.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => {
  const file = path.join(root, name);
  return existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
};
const settings = { ...read('.env.example'), ...read('.env') };
if (settings.LABFLOW_ENV !== 'local') {
  process.stderr.write('Refused: LABFLOW_ENV must be local\n');
  process.exit(1);
}
const env = { ...process.env, ...settings };
if (!env.GOTRUE_ADMIN_TOKEN) {
  env.GOTRUE_ADMIN_TOKEN = execFileSync(
    process.execPath,
    [path.join(root, 'scripts/gotrue-admin-token.mjs')],
    { env, encoding: 'utf8' },
  ).trim();
}

const jobs =
  process.argv[2] === 'seed:people'
    ? [['@labflow/api', 'seed:people']]
    : [
        ['@labflow/api', 'dev'],
        ['@labflow/api', 'dev:pictures'],
        ['@labflow/worker', 'dev'],
        ['@labflow/web', process.argv[2] === 'preview' ? 'preview' : 'dev'],
      ];
process.exitCode = await runTogether(
  jobs.map(([name, script]) => ['pnpm', ['--filter', name, script]]),
  { cwd: root, env },
);
