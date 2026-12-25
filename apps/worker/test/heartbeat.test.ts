// The worker's sign of life (P0-13).
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isAlive, MAX_AGE_MS, touch } from '../src/heartbeat.js';
import { createLogger } from '../src/log.js';
import { startRelay } from '../src/relay.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'labflow-heartbeat-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true });
});

describe('heartbeat', () => {
  it('is alive after a touch, and not before one or long after', () => {
    const file = path.join(dir, 'alive');
    expect(isAlive(file)).toBe(false);
    touch(file);
    expect(isAlive(file)).toBe(true);
    const old = new Date(Date.now() - MAX_AGE_MS - 5000);
    utimesSync(file, old, old);
    expect(isAlive(file)).toBe(false);
    touch(file);
    expect(isAlive(file)).toBe(true);
  });

  it('beats after a pass that worked, never after one that failed', async () => {
    const log = createLogger(() => undefined);
    const beat = vi.fn();
    const good = startRelay(() => Promise.resolve(0), log, 5, 'relay.failed', beat);
    await vi.waitFor(() => {
      expect(beat).toHaveBeenCalled();
    });
    await good.stop();

    const never = vi.fn();
    const pass = vi.fn(() => Promise.reject(new Error('down')));
    const bad = startRelay(pass, log, 5, 'relay.failed', never);
    await vi.waitFor(() => {
      expect(pass.mock.calls.length).toBeGreaterThan(2);
    });
    await bad.stop();
    expect(never).not.toHaveBeenCalled();
  });
});
