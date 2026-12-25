// Verifies every audit chain, compares it with the last anchor and writes a new
// one (P0-10b, SEC-C-22, REQ-CMP-01, architecture/23 section 8).
//
// The database can prove a chain is unbroken, but someone with full rights could
// rewrite history and compute every hash again. The anchor lives where they
// can't reach: another bucket, write once. It holds lab ids, positions and hashes.
//
// A chain that fails is never anchored again until it passes. Its old entry is
// carried forward, so the alert comes back every night and a bad state can't
// become the reference.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ChainState, Upkeep } from '@labflow/db/worker';
import { listObjects, s3Request, StorageError, type S3Options } from '@labflow/storage';
import type { Logger } from './log.js';
import { JobRefused } from './refused.js';

const Entry = z.strictObject({
  seq: z.string().regex(/^\d{1,19}$/),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  /** The chain failed its last check, and this is the last good state. */
  held: z.literal(true).optional(),
});
type Entry = z.infer<typeof Entry>;
const AnchorFile = z.strictObject({
  version: z.literal(1),
  at: z.iso.datetime(),
  previous: z.strictObject({ key: z.string(), sha256: z.string() }).nullable(),
  auth: Entry.nullable(),
  labs: z.record(z.uuid(), Entry),
});
export type AnchorFile = z.infer<typeof AnchorFile>;

export interface AnchorStore {
  latest(): Promise<{ readonly key: string; readonly body: string } | null>;
  /** null: no such file. */
  read(key: string): Promise<string | null>;
  /** Fails if the key exists. */
  write(key: string, body: string): Promise<void>;
}

export function s3AnchorStore(options: S3Options): AnchorStore {
  const read = async (key: string): Promise<string | null> => {
    const response = await s3Request(options, { method: 'GET', key });
    if (response.ok) return response.text();
    await response.body?.cancel();
    if (response.status === 404) return null;
    throw new StorageError(`anchor store refused a read (${String(response.status)})`);
  };
  return {
    read,
    async latest() {
      const year = (options.now?.() ?? new Date()).getUTCFullYear();
      for (const y of [year, year - 1]) {
        let key = '';
        for await (const page of listObjects(options, { prefix: `anchors/${String(y)}/` })) {
          for (const o of page.objects) if (o.key > key) key = o.key;
        }
        if (key) {
          const body = await read(key);
          if (body === null) throw new StorageError('anchor store lost a listed file');
          return { key, body };
        }
      }
      return null;
    },
    async write(key, body) {
      const response = await s3Request(options, {
        method: 'PUT',
        key,
        headers: { 'content-type': 'application/json', 'if-none-match': '*' },
        body,
      });
      await response.body?.cancel();
      if (!response.ok) {
        throw new StorageError(`anchor store refused a write (${String(response.status)})`);
      }
    },
  };
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
/** Sorts by time. */
const keyFor = (at: Date): string =>
  `anchors/${String(at.getUTCFullYear())}/${at.toISOString().replace(/[:.]/g, '-')}.json`;

type Alert = 'CHAIN_BROKEN' | 'CHAIN_BEHIND_ANCHOR' | 'ANCHOR_MISMATCH';

/** What is wrong with a chain, or null. */
export function judge(state: ChainState, before: Entry | null): Alert | null {
  if (before && BigInt(state.seq) < BigInt(before.seq)) return 'CHAIN_BEHIND_ANCHOR';
  if (before && before.seq !== '0' && state.anchorHash !== before.hash) return 'ANCHOR_MISMATCH';
  return state.problems > 0 ? 'CHAIN_BROKEN' : null;
}

export interface AnchorDeps {
  readonly upkeep: Pick<
    Upkeep,
    'labIds' | 'checkLabChain' | 'checkAuthChain' | 'health' | 'holdSweep'
  >;
  readonly store: AnchorStore;
  readonly log: Logger;
  readonly now?: () => Date;
}

const HOUR_MS = 3_600_000;

export async function runAnchor(deps: AnchorDeps, jobId: string): Promise<string> {
  const { upkeep, store, log } = deps;
  const at = (deps.now ?? (() => new Date()))();
  let alerts = 0;
  const alert = (code: string, tenantId?: string): void => {
    alerts++;
    log.error('anchor.alert', { jobId, code, ...(tenantId ? { tenantId } : {}) });
  };

  const latest = await store.latest();
  const lastOk = (await upkeep.health()).find((h) => h.topic === 'upkeep.anchor')?.lastOkAt;
  let last: AnchorFile | null = null;
  if (latest) {
    try {
      last = AnchorFile.parse(JSON.parse(latest.body));
    } catch {
      throw new JobRefused('ANCHOR_UNREADABLE');
    }
  }
  // The database remembers a good run, but its file is gone. Starting over would
  // accept whatever the chains hold now, so a person has to look first. A run
  // can take up to an hour.
  if (lastOk && (!last || Date.parse(last.at) < lastOk.getTime() - HOUR_MS)) {
    throw new JobRefused('ANCHOR_MISSING');
  }
  if (last?.previous) {
    const body = await store.read(last.previous.key);
    if (body === null || sha256(body) !== last.previous.sha256) alert('ANCHOR_FILE_CHANGED');
  }

  /** The entry to write: the new state, or the old one when something is wrong. */
  const settle = async (
    before: Entry | null,
    check: (seq: string) => Promise<ChainState>,
    tenantId?: string,
  ): Promise<Entry | null> => {
    let state: ChainState;
    try {
      state = await check(before?.seq ?? '0');
    } catch (error) {
      log.error('anchor.check_failed', { jobId, ...(tenantId ? { tenantId } : {}), err: error });
      alert('CHECK_FAILED', tenantId);
      await upkeep.holdSweep();
      return before && { ...before, held: true };
    }
    const wrong = judge(state, before);
    if (!wrong) return { seq: state.seq, hash: state.hash };
    alert(wrong, tenantId);
    // Most likely a restore. Then files can have lost their records too (SEC-B-42).
    if (wrong !== 'CHAIN_BROKEN') await upkeep.holdSweep();
    return before && { ...before, held: true };
  };

  const auth = await settle(last?.auth ?? null, (seq) => upkeep.checkAuthChain(seq));
  const labs: Record<string, Entry> = {};
  const ids = await upkeep.labIds();
  for (const id of ids) {
    const entry = await settle(last?.labs[id] ?? null, (seq) => upkeep.checkLabChain(id, seq), id);
    if (entry) labs[id] = entry;
  }
  const known = new Set(ids);
  for (const [id, before] of Object.entries(last?.labs ?? {})) {
    if (known.has(id)) continue;
    alert('LAB_MISSING', id);
    await upkeep.holdSweep();
    labs[id] = { ...before, held: true };
  }

  const file: AnchorFile = {
    version: 1,
    at: at.toISOString(),
    previous: latest && { key: latest.key, sha256: sha256(latest.body) },
    auth,
    labs,
  };
  await store.write(keyFor(at), JSON.stringify(file));
  if (!last) log.warn('anchor.first', { jobId });
  return alerts > 0 ? 'done_with_alerts' : 'done';
}
