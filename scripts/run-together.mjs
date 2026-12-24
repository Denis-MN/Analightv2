// Runs several commands side by side. When one ends, or this process is told to
// stop, all of them stop. Each command gets its own process group, because
// "pnpm run" starts a shell that starts the real program, and a signal to pnpm
// alone can leave that program running.
import { spawn } from 'node:child_process';

const FORCE_AFTER_MS = 5_000;
const CHECK_EVERY_MS = 50;

/** Signals a whole group. False when nothing in it is left. */
function signal(child, name) {
  if (child.pid === undefined) return false;
  try {
    process.kill(-child.pid, name);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    // macOS answers EPERM for a group whose last process is just ending.
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

/**
 * @param {[command: string, args: string[]][]} commands
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} options
 * @returns {Promise<number>} the exit code of the first command to end, or 0
 *   when stopped by a signal. Resolves once every process has gone.
 */
export function runTogether(commands, options = {}) {
  return new Promise((resolve) => {
    let result;
    const children = commands.map(([command, args]) =>
      // No keyboard input: a separate group may not read from the terminal.
      spawn(command, args, { ...options, detached: true, stdio: ['ignore', 'inherit', 'inherit'] }),
    );

    const stop = (code) => {
      if (result !== undefined) return;
      result = code;
      const started = Date.now();
      let forced = false;
      for (const child of children) signal(child, 'SIGTERM');
      const timer = setInterval(() => {
        const left = children.filter((child) => signal(child, 0));
        if (left.length === 0) {
          clearInterval(timer);
          for (const name of SIGNALS) process.off(name, onSignal);
          resolve(result);
        } else if (!forced && Date.now() - started > FORCE_AFTER_MS) {
          forced = true;
          for (const child of left) signal(child, 'SIGKILL');
        }
      }, CHECK_EVERY_MS);
    };

    const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const onSignal = () => stop(0);
    for (const name of SIGNALS) process.on(name, onSignal);
    for (const child of children) {
      child.once('error', (error) => {
        process.stderr.write(`Could not start: ${error.message}\n`);
        stop(1);
      });
      child.once('exit', (code) => stop(code ?? 1));
    }
  });
}
