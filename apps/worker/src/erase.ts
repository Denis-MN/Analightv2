// Deletes the pictures of request forms a Lab Admin erased (D-116, SEC-C-78). Each
// lab in its own context. A picture that can't be deleted now stays on the list for
// the next hour, and a run that isn't good in 3 hours is an alert.
import {
  pictureErased,
  picturesToErase,
  type Upkeep,
  type WorkerDatabase,
} from '@labflow/db/worker';
import { eraseObject, type S3Options } from '@labflow/storage';
import type { Logger } from './log.js';

export interface EraseDeps {
  readonly upkeep: Pick<Upkeep, 'labIds'>;
  readonly labs: Pick<WorkerDatabase, 'withLabJob'>;
  /** Lists and deletes versions of request forms only. No other key can (SEC-C-78). */
  readonly pictures: S3Options;
  readonly log: Logger;
}

export async function runErase(deps: EraseDeps, jobId: string): Promise<string> {
  const { upkeep, labs, pictures, log } = deps;
  let failed = 0;
  for (const tenantId of await upkeep.labIds()) {
    const job = { tenantId, jobId };
    let count = 0;
    try {
      for (const { formId, storageKey } of await labs.withLabJob(job, picturesToErase)) {
        await eraseObject(pictures, storageKey);
        await labs.withLabJob(job, (tx) => pictureErased(tx, formId));
        count += 1;
      }
    } catch (error) {
      failed += 1;
      log.error('erase.lab_failed', { jobId, tenantId, err: error });
    }
    if (count > 0) log.info('erase.removed', { jobId, tenantId, count });
  }
  // Every other lab is done. A retry only repeats what is left.
  if (failed > 0) throw new Error('some pictures were not erased');
  return 'done';
}
