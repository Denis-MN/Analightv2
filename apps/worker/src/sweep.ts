// Removes stored files that have no record (P0-10b, SEC-C-36, SEC-B-42,
// architecture/23 section 9). A failed upload can leave one behind.
//
// After a restore, good reports look exactly like strays. So this job would
// rather do nothing than delete a wrong file:
//   * it needs a good anchor run in the last 24 hours. That run is what notices
//     a restore, and it then holds the sweep for 7 days;
//   * it leaves files younger than 24 hours, and labs being restored;
//   * over 50 strays or 1% of a lab's files, that lab is left for a person;
//   * over 200 strays in all, nothing is deleted.
// It deletes without naming a version, so a file can be brought back.
import { recordedKeys, sweepAllowed, type Upkeep, type WorkerDatabase } from '@labflow/db/worker';
import { listObjects, s3Request, StorageError, type S3Options } from '@labflow/storage';
import type { Logger } from './log.js';

const DAY_MS = 24 * 3_600_000;
export const MAX_PER_LAB = 50;
export const MAX_SHARE = 0.01;
/** The 1% limit counts only above this many, or a small lab could never be swept (security/24). */
export const SHARE_FROM = 5;
export const MAX_PER_RUN = 200;

export interface SweepDeps {
  readonly upkeep: Pick<Upkeep, 'health' | 'labIds'>;
  readonly labs: Pick<WorkerDatabase, 'withLabJob'>;
  /** List and delete only. Never the API's key (SEC-C-36). */
  readonly files: S3Options;
  readonly log: Logger;
  readonly now?: () => Date;
}

/** null: skipped, so it doesn't count as a good run. */
export async function runSweep(deps: SweepDeps, jobId: string): Promise<string | null> {
  const { upkeep, labs, files, log } = deps;
  const now = (deps.now ?? (() => new Date()))().getTime();

  const health = await upkeep.health();
  const anchored = health.find((h) => h.topic === 'upkeep.anchor')?.lastOkAt;
  const held = health.find((h) => h.topic === 'upkeep.sweep')?.held !== false;
  if (held || !anchored || anchored.getTime() < now - DAY_MS) {
    log.warn('sweep.skipped', { jobId, code: held ? 'HELD' : 'NO_RECENT_ANCHOR' });
    return null;
  }

  const folders: string[] = [];
  for await (const page of listObjects(files, { prefix: 'tenants/', delimiter: '/' })) {
    folders.push(...page.prefixes.map((p) => p.split('/')[1] ?? ''));
  }
  // Read after the list, so a lab made meanwhile isn't reported as unknown.
  const known = new Set(await upkeep.labIds());
  const unknown = folders.filter((f) => !known.has(f)).length;
  if (unknown > 0) log.error('sweep.alert', { jobId, code: 'UNKNOWN_LAB', count: unknown });

  const strays = new Map<string, string[]>();
  for (const tenantId of folders.filter((f) => known.has(f))) {
    const job = { tenantId, jobId };
    if (!(await labs.withLabJob(job, sweepAllowed))) continue;
    let total = 0;
    const found: string[] = [];
    for await (const page of listObjects(files, { prefix: `tenants/${tenantId}/` })) {
      total += page.objects.length;
      const old = page.objects
        .filter((o) => o.lastModified.getTime() < now - DAY_MS)
        .map((o) => o.key);
      if (old.length === 0) continue;
      const recorded = await labs.withLabJob(job, (tx) => recordedKeys(tx, old));
      found.push(...old.filter((key) => !recorded.has(key)));
    }
    if (found.length === 0) continue;
    if (
      found.length > MAX_PER_LAB ||
      (found.length > SHARE_FROM && found.length > total * MAX_SHARE)
    ) {
      log.error('sweep.alert', { jobId, tenantId, code: 'LAB_LIMIT', count: found.length });
      continue;
    }
    strays.set(tenantId, found);
  }

  const count = [...strays.values()].reduce((n, keys) => n + keys.length, 0);
  if (count > MAX_PER_RUN) {
    log.error('sweep.alert', { jobId, code: 'RUN_LIMIT', count });
    return 'stopped';
  }
  for (const [tenantId, keys] of strays) {
    for (const key of keys) {
      const response = await s3Request(files, { method: 'DELETE', key });
      await response.body?.cancel();
      if (!response.ok) {
        throw new StorageError(`object storage refused a delete (${String(response.status)})`);
      }
    }
    log.info('sweep.removed', { jobId, tenantId, count: keys.length });
  }
  return 'done';
}
