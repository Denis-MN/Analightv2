// `pnpm db:migrate` applies to the dev database. `--test` targets labflow_test.
import { fileURLToPath } from 'node:url';
import { migrate } from './migrate.js';

const useTest = process.argv.includes('--test');
const key = useTest ? 'DATABASE_TEST_OWNER_URL' : 'DATABASE_OWNER_URL';
const url = process.env[key];
if (!url) {
  process.stderr.write(`${key} is not set. Copy .env.example to .env\n`);
  process.exit(1);
}

const dir = fileURLToPath(new URL('../../migrations', import.meta.url));
const result = await migrate(url, dir);
process.stdout.write(
  `Migrations: ${String(result.applied.length)} applied, ${String(result.alreadyApplied.length)} already in place\n`,
);
for (const name of result.applied) process.stdout.write(`  applied ${name}\n`);
