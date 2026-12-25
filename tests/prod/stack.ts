// Helpers for tests against the production-like stack (P0-13). They run commands
// inside its containers, because the database, the login service and the storage
// have no port. Start it first: pnpm prod:build && pnpm prod:up.
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const WEB = 'http://localhost:8080';
export const MAIL = 'http://localhost:8026';

const COMPOSE = [
  'compose',
  '-f',
  'docker-compose.prod.yml',
  '--env-file',
  '.prod/settings.env',
] as const;

export interface Ran {
  readonly status: number | null;
  readonly out: string;
  readonly err: string;
}

function docker(args: readonly string[], input = ''): Ran {
  const r = spawnSync('docker', args, {
    cwd: root,
    input,
    encoding: 'utf8',
    timeout: 45_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.error) throw r.error;
  return { status: r.status, out: r.stdout, err: r.stderr };
}

/** Runs a command in a running container of the stack. */
export const inside = (service: string, command: readonly string[], input = ''): Ran =>
  docker([...COMPOSE, 'exec', '-T', service, ...command], input);

/**
 * Runs a script in the API or worker container, with that container's own
 * settings and packages. It prints one JSON value.
 */
export function script(service: 'api' | 'worker', code: string): unknown {
  const r = docker(
    [...COMPOSE, 'exec', '-T', '-w', `/app/apps/${service}`, service, 'node', '--input-type=module', '-'], // prettier-ignore
    code,
  );
  if (r.status !== 0) throw new Error(`Script in ${service} failed: ${r.err.slice(0, 2000)}`);
  return JSON.parse(r.out) as unknown;
}

/** SQL as a role, over the container's own socket. Rows as text, one per line. */
export function sql(role: 'postgres' | 'labflow_owner', text: string): string {
  const r = inside(
    'postgres',
    ['psql', '-U', role, '-d', 'labflow', '-v', 'ON_ERROR_STOP=1', '-qtA'],
    text,
  );
  if (r.status !== 0) throw new Error(`SQL failed: ${r.err.slice(0, 2000)}`);
  return r.out.trim();
}

/** Any other docker compose command on this stack. */
export const compose = (...args: readonly string[]): Ran => docker([...COMPOSE, ...args]);

export function logs(service: string): string {
  const r = docker([...COMPOSE, 'logs', '--no-log-prefix', '--no-color', service]);
  return r.out + r.err;
}

/** A command in a fresh container of an image, with no network. */
export const inImage = (image: string, entrypoint: string, args: readonly string[]): string =>
  execFileSync(
    'docker',
    ['run', '--rm', '--network', 'none', '--entrypoint', entrypoint, image, ...args],
    { encoding: 'utf8', timeout: 45_000, maxBuffer: 32 * 1024 * 1024 },
  );

export const inspect = (what: string, format: string): unknown =>
  JSON.parse(
    execFileSync('docker', ['inspect', what, '--format', `{{json ${format}}}`], {
      encoding: 'utf8',
    }),
  ) as unknown;
