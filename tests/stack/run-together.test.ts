import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// pnpm dev must never leave a program running. Each stand-in is a shell that
// starts node, like "pnpm run" does. The node process names a file after its pid.
const SCRIPT = pathToFileURL(path.resolve(import.meta.dirname, '../../scripts/run-together.mjs'));
let dir = '';

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'run-together-'));
});
afterEach(() => {
  for (const pid of pids()) if (alive(pid)) process.kill(pid, 'SIGKILL');
  rmSync(dir, { recursive: true, force: true });
});

const pids = () => readdirSync(dir).map(Number);
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function program(body: string): [string, string[]] {
  const code = `require('fs').writeFileSync(process.env.PIDS + '/' + process.pid, '');${body}`;
  // The trailing command keeps the shell from replacing itself with node.
  return ['sh', ['-c', `"$NODE" -e "$0"; code=$?; exit $code`, code]];
}
const RUNS = program('setInterval(() => {}, 1000)');
const IGNORES_TERM = program("process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)");
/** Fails once all the others are up. */
const FAILS = program(
  `setInterval(() => require('fs').readdirSync(process.env.PIDS).length === 3 && process.exit(3), 20)`,
);

function run(commands: [string, string[]][]) {
  const code = `import { runTogether } from ${JSON.stringify(SCRIPT.href)};
    process.exitCode = await runTogether(${JSON.stringify(commands)});`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
    env: { ...process.env, PIDS: dir, NODE: process.execPath },
    stdio: 'ignore',
  });
  const ended = new Promise<number | null>((resolve) => child.once('exit', resolve));
  return { child, ended };
}

describe('runTogether', () => {
  it('stops every program when one fails, and passes its exit code on', async () => {
    const { ended } = run([RUNS, FAILS, RUNS]);
    expect(await ended).toBe(3);
    expect(pids()).toHaveLength(3);
    expect(pids().filter(alive)).toEqual([]);
  });

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)('stops every program on %s', async (name) => {
    const { child, ended } = run([RUNS, RUNS]);
    await vi.waitFor(() => {
      expect(pids()).toHaveLength(2);
    }, 5_000);
    child.kill(name);
    expect(await ended).toBe(0);
    expect(pids().filter(alive)).toEqual([]);
  });

  it('forces a program that ignores the request', async () => {
    const { child, ended } = run([IGNORES_TERM, RUNS]);
    await vi.waitFor(() => {
      expect(pids()).toHaveLength(2);
    }, 5_000);
    child.kill('SIGTERM');
    expect(await ended).toBe(0);
    expect(pids().filter(alive)).toEqual([]);
  }, 15_000);

  it('stops the rest when one cannot start', async () => {
    const { ended } = run([RUNS, ['no-such-program-for-test', []]]);
    expect(await ended).toBe(1);
    expect(pids().filter(alive)).toEqual([]);
  });
});
