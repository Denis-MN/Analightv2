// The nightly anchor (P0-10b, SEC-C-22, REQ-CMP-01, architecture/23 section 8).
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChainState } from '@labflow/db/worker';
import { judge, runAnchor, type AnchorFile, type AnchorStore } from '../src/anchor.js';
import { createLogger } from '../src/log.js';

const LAB = randomUUID();
const OTHER = randomUUID();
const h = (c: string): string => c.repeat(64);

class MemoryStore implements AnchorStore {
  readonly files = new Map<string, string>();
  latest() {
    const key = [...this.files.keys()].sort().at(-1);
    return Promise.resolve(key ? { key, body: this.files.get(key) ?? '' } : null);
  }
  read(key: string) {
    return Promise.resolve(this.files.get(key) ?? null);
  }
  write(key: string, body: string) {
    if (this.files.has(key)) return Promise.reject(new Error('exists'));
    this.files.set(key, body);
    return Promise.resolve();
  }
  last(): AnchorFile {
    return JSON.parse(
      [...this.files].sort(([a], [b]) => (a < b ? -1 : 1)).at(-1)?.[1] ?? '',
    ) as AnchorFile;
  }
}

/** A chain as the hash at each position, from 1. */
type Chain = string[];
const state = (chain: Chain, seq: string, problems = 0): ChainState => ({
  seq: String(chain.length),
  hash: chain.at(-1) ?? h('0'),
  problems,
  anchorHash: chain[Number(seq) - 1] ?? null,
});

let store: MemoryStore;
let chains: Record<string, Chain>;
let lines: string[];
let lastOkAt: Date | null;
let night: Date;
const holdSweep = vi.fn(() => Promise.resolve());

beforeEach(() => {
  store = new MemoryStore();
  chains = { [LAB]: [h('a'), h('b')], [OTHER]: [h('c')] };
  lines = [];
  lastOkAt = null;
  night = new Date('2026-12-24T23:00:00Z');
  holdSweep.mockClear();
});

async function run(over: { check?: (id: string) => Promise<ChainState> } = {}): Promise<string> {
  const outcome = await runAnchor(
    {
      store,
      now: () => night,
      log: createLogger((l) => lines.push(l)),
      upkeep: {
        labIds: () => Promise.resolve(Object.keys(chains)),
        checkLabChain: (id, seq) =>
          over.check?.(id) ?? Promise.resolve(state(chains[id] ?? [], seq)),
        checkAuthChain: (seq) => Promise.resolve(state([h('d')], seq)),
        health: () =>
          Promise.resolve([{ topic: 'upkeep.anchor', lastOkAt, overdue: false, held: false }]),
        holdSweep,
      },
    },
    randomUUID(),
  );
  lastOkAt = night;
  night = new Date(night.getTime() + 24 * 3_600_000);
  return outcome;
}
const alerts = () =>
  lines
    .map((l) => JSON.parse(l) as { msg: string; code?: string; tenantId?: string })
    .filter((l) => l.msg === 'anchor.alert')
    .map((l) => [l.code, l.tenantId]);

describe('runAnchor()', () => {
  it('writes each chain, and links each file to the one before', async () => {
    expect(await run()).toBe('done');
    const first = [...store.files.keys()][0];
    chains[LAB]?.push(h('e'));
    expect(await run()).toBe('done');
    expect(store.last()).toMatchObject({
      previous: { key: first },
      auth: { seq: '1', hash: h('d') },
      labs: { [LAB]: { seq: '3', hash: h('e') }, [OTHER]: { seq: '1', hash: h('c') } },
    });
    expect(alerts()).toEqual([]);
    expect(holdSweep).not.toHaveBeenCalled();
  });

  it('catches history rewritten with every hash computed again, every night', async () => {
    await run();
    chains[LAB] = [h('1'), h('2'), h('3')];
    expect(await run()).toBe('done_with_alerts');
    expect(await run()).toBe('done_with_alerts');
    expect(alerts()).toEqual([
      ['ANCHOR_MISMATCH', LAB],
      ['ANCHOR_MISMATCH', LAB],
    ]);
    // The bad state never becomes the reference. The other lab is still anchored.
    expect(store.last().labs[LAB]).toEqual({ seq: '2', hash: h('b'), held: true });
    expect(store.last().labs[OTHER]?.held).toBeUndefined();
  });

  it('takes a shorter chain for a restore, and holds the file sweep', async () => {
    await run();
    chains[LAB]?.pop();
    await run();
    expect(alerts()).toEqual([['CHAIN_BEHIND_ANCHOR', LAB]]);
    expect(holdSweep).toHaveBeenCalled();
  });

  it('reports a lab that is gone', async () => {
    await run();
    chains = { [LAB]: chains[LAB] ?? [] };
    await run();
    expect(alerts()).toEqual([['LAB_MISSING', OTHER]]);
    expect(store.last().labs[OTHER]).toMatchObject({ held: true });
  });

  it('goes on when one lab cannot be checked, without its error text', async () => {
    await run();
    await run({
      check: (id) =>
        id === LAB
          ? Promise.reject(new Error('person@example.test'))
          : Promise.resolve(state(chains[id] ?? [], '1')),
    });
    expect(alerts()).toEqual([['CHECK_FAILED', LAB]]);
    expect(store.last().labs[LAB]).toMatchObject({ seq: '2', held: true });
    expect(lines.join('')).not.toContain('person@example.test');
  });

  it('refuses to start over when the last file is missing or unreadable', async () => {
    await run();
    const [key] = [...store.files.keys()];
    store.files.set(key ?? '', '{"version":1}');
    await expect(run()).rejects.toMatchObject({ code: 'ANCHOR_UNREADABLE' });
    store.files.clear();
    await expect(run()).rejects.toMatchObject({ code: 'ANCHOR_MISSING' });
    expect(store.files.size).toBe(0);
  });

  it('notices an older file standing in for the last one', async () => {
    await run();
    await run();
    store.files.delete([...store.files.keys()].sort().at(-1) ?? '');
    await expect(run()).rejects.toMatchObject({ code: 'ANCHOR_MISSING' });
  });

  it('notices a changed earlier file', async () => {
    await run();
    const [key] = [...store.files.keys()];
    await run();
    store.files.set(key ?? '', '{}');
    await run();
    expect(alerts()).toEqual([['ANCHOR_FILE_CHANGED', undefined]]);
  });
});

describe('judge()', () => {
  it('compares long positions as numbers, not text', () => {
    const before = { seq: '9', hash: h('a') };
    expect(judge({ seq: '10', hash: h('b'), problems: 0, anchorHash: h('a') }, before)).toBeNull();
  });
  it('reports a broken chain that was never anchored', () => {
    expect(judge({ seq: '1', hash: h('a'), problems: 1, anchorHash: null }, null)).toBe(
      'CHAIN_BROKEN',
    );
  });
});
