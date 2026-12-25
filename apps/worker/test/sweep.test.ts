// The file sweep's limits (P0-10b, SEC-C-36, SEC-B-42, architecture/23 section 9).
// Storage here is a small in-memory S3 behind fetch.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { WorkerDatabase } from '@labflow/db/worker';
import type { S3Options } from '@labflow/storage';
import { createLogger } from '../src/log.js';
import { runSweep } from '../src/sweep.js';

const NOW = Date.parse('2026-12-25T00:00:00Z');
const HOUR = 3_600_000;

let objects: Map<string, number>;
let recorded: Set<string>;
let known: Set<string>;
let restoring: Set<string>;
let lines: string[];
let anchoredAt: Date | null;
let held: boolean;

beforeEach(() => {
  objects = new Map();
  recorded = new Set();
  known = new Set();
  restoring = new Set();
  lines = [];
  anchoredAt = new Date(NOW - HOUR);
  held = false;
});

/** Pages of 100, so the paging is used too. */
const s3: typeof fetch = (input, init) => {
  const url = new URL(input);
  if (init?.method === 'DELETE') {
    objects.delete(url.pathname.replace('/synthetic-files/', ''));
    return Promise.resolve(new Response(null, { status: 204 }));
  }
  const prefix = url.searchParams.get('prefix') ?? '';
  const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  if (url.searchParams.has('delimiter')) {
    const folders = new Set(keys.map((k) => `${k.split('/').slice(0, 2).join('/')}/`));
    return Promise.resolve(
      new Response(
        `<ListBucketResult><IsTruncated>false</IsTruncated>${[...folders].map((f) => `<CommonPrefixes><Prefix>${f}</Prefix></CommonPrefixes>`).join('')}</ListBucketResult>`,
      ),
    );
  }
  const from = Number(url.searchParams.get('continuation-token') ?? 0);
  const more = keys.length > from + 100;
  const items = keys
    .slice(from, from + 100)
    .map(
      (k) =>
        `<Contents><Key>${k}</Key><LastModified>${new Date(objects.get(k) ?? 0).toISOString()}</LastModified></Contents>`,
    );
  return Promise.resolve(
    new Response(
      `<ListBucketResult><IsTruncated>${String(more)}</IsTruncated>${more ? `<NextContinuationToken>${String(from + 100)}</NextContinuationToken>` : ''}${items.join('')}</ListBucketResult>`,
    ),
  );
};
const files: S3Options = {
  endpoint: 'https://files.example.test',
  region: 'ke-test-1',
  bucket: 'synthetic-files',
  accessKey: 'synthetic',
  secretKey: 'synthetic-secret-for-tests',
  fetch: s3,
};

/** Answers the sweep's two questions about a lab from the sets above. */
const labs: Pick<WorkerDatabase, 'withLabJob'> = {
  withLabJob: ({ tenantId }, fn) =>
    fn({
      execute: (query: { queryChunks: unknown[] }) => {
        const param = query.queryChunks.find(
          (c): c is string => typeof c === 'string' && c.startsWith('['),
        );
        if (param === undefined) {
          return Promise.resolve({ rows: restoring.has(tenantId) ? [] : [{}] });
        }
        const keys = (JSON.parse(param) as string[]).filter((k) => recorded.has(k));
        return Promise.resolve({ rows: keys.map((k) => ({ storage_key: k })) });
      },
    } as never),
};

const run = () =>
  runSweep(
    {
      files,
      labs,
      now: () => new Date(NOW),
      log: createLogger((l) => lines.push(l)),
      upkeep: {
        labIds: () => Promise.resolve([...known]),
        health: () =>
          Promise.resolve([
            { topic: 'upkeep.anchor', lastOkAt: anchoredAt, overdue: false, held: false },
            { topic: 'upkeep.sweep', lastOkAt: null, overdue: false, held },
          ]),
      },
    },
    randomUUID(),
  );

function lab(good: number, strays: number, ageHours = 25): string {
  const id = randomUUID();
  known.add(id);
  for (let i = 0; i < good + strays; i++) {
    const key = `tenants/${id}/report_pdf/2026/12/${randomUUID()}.pdf`;
    objects.set(key, NOW - ageHours * HOUR);
    if (i < good) recorded.add(key);
  }
  return id;
}
const strays = () => [...objects.keys()].filter((k) => !recorded.has(k)).length;
const codes = () =>
  lines
    .map((l) => JSON.parse(l) as { msg: string; code?: string })
    .filter((l) => l.code)
    .map((l) => l.code);

describe('runSweep()', () => {
  it('deletes strays and keeps recorded files', async () => {
    lab(250, 2);
    expect(await run()).toBe('done');
    expect(strays()).toBe(0);
    expect(objects.size).toBe(250);
  });

  it('keeps a file younger than 24 hours', async () => {
    lab(200, 1, 23);
    await run();
    expect(strays()).toBe(1);
  });

  it.each([
    ['more than 5 files and 1% of the lab', 100, 6],
    ['more than 50 files', 6000, 51],
  ])('leaves a lab with %s for a person, and still does the others', async (_n, good, bad) => {
    lab(good, bad);
    lab(200, 2);
    expect(await run()).toBe('done');
    expect(strays()).toBe(bad);
    expect(codes()).toEqual(['LAB_LIMIT']);
  });

  it('deletes nothing at all over 200 in one run', async () => {
    for (let i = 0; i < 5; i++) lab(4100, 41);
    expect(await run()).toBe('stopped');
    expect(strays()).toBe(205);
    expect(codes()).toEqual(['RUN_LIMIT']);
  });

  it('sweeps up to 5 files in a small lab (security/24)', async () => {
    lab(20, 5);
    expect(await run()).toBe('done');
    expect(strays()).toBe(0);
    expect(codes()).toEqual([]);
  });

  it('reports an unknown lab and leaves its files', async () => {
    known.delete(lab(0, 1));
    await run();
    expect(strays()).toBe(1);
    expect(codes()).toEqual(['UNKNOWN_LAB']);
  });

  it('leaves a lab that is being restored', async () => {
    restoring.add(lab(200, 1));
    await run();
    expect(strays()).toBe(1);
  });

  it.each([
    ['held', () => (held = true), 'HELD'],
    ['no anchor yet', () => (anchoredAt = null), 'NO_RECENT_ANCHOR'],
    ['an old anchor', () => (anchoredAt = new Date(NOW - 25 * HOUR)), 'NO_RECENT_ANCHOR'],
  ])('does nothing with %s', async (_name, set, code) => {
    lab(200, 1);
    set();
    expect(await run()).toBeNull();
    expect(strays()).toBe(1);
    expect(codes()).toEqual([code]);
  });

  it('stops on a list it cannot read, before deleting', async () => {
    lab(200, 1);
    const broken: typeof fetch = (input, init) =>
      new URL(input).searchParams.has('delimiter')
        ? s3(input, init)
        : Promise.resolve(new Response('<ListBucketResult>'));
    const options = { ...files, fetch: broken };
    await expect(
      runSweep(
        {
          files: options,
          labs,
          now: () => new Date(NOW),
          log: createLogger(() => undefined),
          upkeep: {
            labIds: () => Promise.resolve([...known]),
            health: () =>
              Promise.resolve([
                { topic: 'upkeep.anchor', lastOkAt: anchoredAt, overdue: false, held: false },
                { topic: 'upkeep.sweep', lastOkAt: null, overdue: false, held: false },
              ]),
          },
        },
        randomUUID(),
      ),
    ).rejects.toThrow('a list we cannot read');
    expect(strays()).toBe(1);
  });
});
