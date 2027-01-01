// The upkeep jobs (P0-10b, architecture/23 section 6). When each one is due is
// decided in the database (jobs.upkeep), so several workers never run one twice.
import type { EmailSealer } from '@labflow/db';
import type { Upkeep, WorkerDatabase } from '@labflow/db/worker';
import type { S3Options } from '@labflow/storage';
import { runAnchor, type AnchorStore } from './anchor.js';
import { runErase } from './erase.js';
import { runMoney } from './money.js';
import type { Logger } from './log.js';
import { JobRefused } from './refused.js';
import type { JobHandler } from './run-job.js';
import { runSweep } from './sweep.js';
import { isUpkeepTopic, type UpkeepTopic } from './topics.js';

export interface UpkeepDeps {
  readonly upkeep: Upkeep;
  readonly labs: WorkerDatabase;
  /** null on a laptop without the settings. The config requires them all elsewhere. */
  readonly anchors: AnchorStore | null;
  readonly files: S3Options | null;
  readonly pictures: S3Options | null;
  readonly sealer: EmailSealer;
  readonly webUrl: string | null;
  readonly log: Logger;
  readonly now?: () => Date;
}

/** Fewer months than this ahead is an alert (SEC-C-23). */
const MIN_MONTHS = 3;

async function tidy({ upkeep, log }: UpkeepDeps, jobId: string): Promise<string> {
  let failed = 0;
  for (const tenantId of await upkeep.labIds()) {
    try {
      await upkeep.tidyLab(tenantId);
    } catch (error) {
      failed++;
      log.error('tidy.lab_failed', { jobId, tenantId, err: error });
    }
  }
  await upkeep.tidyIdentity();
  // Every other lab is done. A retry only repeats what is left.
  if (failed > 0) throw new Error('some labs were not tidied');
  return 'done';
}

async function partitions({ upkeep, log }: UpkeepDeps, jobId: string): Promise<string> {
  const months = await upkeep.partitionMonthsLeft();
  if (months < MIN_MONTHS)
    log.error('partitions.alert', { jobId, code: 'FEW_LEFT', count: months });
  await upkeep.ensurePartitions();
  return 'done';
}

export function upkeepHandler(deps: UpkeepDeps): JobHandler {
  const { log } = deps;
  const notSetUp = (jobId: string, topic: UpkeepTopic): null => {
    log.warn('upkeep.not_set_up', { jobId, topic });
    return null;
  };
  const runs: Record<UpkeepTopic, (jobId: string) => Promise<string | null>> = {
    'upkeep.tidy': (id) => tidy(deps, id),
    'upkeep.partitions': (id) => partitions(deps, id),
    'upkeep.anchor': async (id) =>
      deps.anchors
        ? runAnchor({ ...deps, store: deps.anchors }, id)
        : notSetUp(id, 'upkeep.anchor'),
    'upkeep.sweep': async (id) =>
      deps.files ? runSweep({ ...deps, files: deps.files }, id) : notSetUp(id, 'upkeep.sweep'),
    'upkeep.erase': async (id) =>
      deps.pictures
        ? runErase({ ...deps, pictures: deps.pictures }, id)
        : notSetUp(id, 'upkeep.erase'),
    'upkeep.money': async (id) =>
      deps.webUrl === null
        ? notSetUp(id, 'upkeep.money')
        : runMoney({ ...deps, webUrl: deps.webUrl }, id),
  };
  return {
    async run(job, jobId) {
      if (!isUpkeepTopic(job.topic)) throw new JobRefused('WRONG_QUEUE');
      const outcome = await runs[job.topic](jobId);
      if (outcome === null) return 'skipped';
      await deps.upkeep.done(job.topic);
      return outcome;
    },
    giveUp: () => Promise.resolve(),
  };
}

const HOUR_MS = 3_600_000;

/** One look at the clock: queues what is due, and once an hour reports what is late. */
export function upkeepClock(
  upkeep: Pick<Upkeep, 'due' | 'health'>,
  log: Logger,
  ignore: ReadonlySet<string> = new Set(),
): () => Promise<number> {
  let nextReport = 0;
  return async () => {
    await upkeep.due();
    if (Date.now() >= nextReport) {
      for (const h of await upkeep.health()) {
        if (h.overdue && !ignore.has(h.topic)) log.error('upkeep.overdue', { topic: h.topic });
      }
      nextReport = Date.now() + HOUR_MS;
    }
    return 0;
  };
}
