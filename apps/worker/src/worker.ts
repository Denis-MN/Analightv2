// Starts the relay and the queue workers (P0-10a, ADR-012, architecture/23).
import { PgBoss } from 'pg-boss';
import { createCheckCodes, createEmailSealer } from '@labflow/db';
import {
  createEmailOpener,
  createQueueConnection,
  createUpkeep,
  createWorkerDatabase,
  INVOICE_TOPIC,
} from '@labflow/db/worker';
import { s3AnchorStore } from './anchor.js';
import type { WorkerConfig } from './config.js';
import { giveUpEmail, sendEmail, type EmailSender } from './email.js';
import { renderInvoice } from './invoice.js';
import { giveUpPdf } from './pdf.js';
import { renderReport } from './report.js';
import type { Logger } from './log.js';
import { relayOnce, startRelay } from './relay.js';
import { runJob, type JobHandler } from './run-job.js';
import { EMAIL_QUEUE, MAINTENANCE_QUEUE, REPORT_QUEUE, type UpkeepTopic } from './topics.js';
import { upkeepClock, upkeepHandler } from './upkeep.js';

/**
 * Everything pg-boss would do beyond moving jobs is off. The tables and the
 * queues come from migrations, and labflow_jobs has no rights for the rest.
 */
export const QUEUE_OPTIONS = {
  schema: 'pgboss',
  migrate: false,
  createSchema: false,
  schedule: false,
  registerInstance: false,
  reindex: false,
  monitorVacuum: false,
  persistWarnings: false,
  persistQueueStats: false,
  openTelemetry: { enabled: false },
} as const;

export interface WorkerOptions extends Omit<WorkerConfig, 'mail'> {
  readonly sender: EmailSender;
  readonly log: Logger;
  /** Seconds between looks at the outbox and the queue. */
  readonly pollSeconds?: number;
  /** Called after each look at the outbox that worked (heartbeat.ts). */
  readonly onPass?: () => void;
}

export interface RunningWorker {
  /** Takes no more jobs and waits for the current ones, up to 30 seconds. */
  stop(): Promise<void>;
}

const EMAIL_WORKERS = 5;
const EMAIL_WORKERS_PER_LAB = 2;
/** Drawing holds the processor, so a few at a time, and one lab can't take them all. */
const REPORT_WORKERS = 2;
const REPORT_WORKERS_PER_LAB = 1;
const STOP_MS = 30_000;
/** Upkeep needs a look every 30 seconds, not every 2. */
const CLOCK_EVERY = 15;

export async function startWorker(options: WorkerOptions): Promise<RunningWorker> {
  const { log, pollSeconds = 2 } = options;
  const labs = createWorkerDatabase({
    connectionString: options.databaseUrl,
    applicationName: 'labflow-worker',
  });
  const queue = createQueueConnection({
    connectionString: options.jobsDatabaseUrl,
    applicationName: 'labflow-queue',
  });
  const closeAll = async (): Promise<void> => {
    await queue.close();
    await labs.close();
  };

  const boss = new PgBoss({ ...QUEUE_OPTIONS, db: queue });
  boss.on('error', (error) => {
    log.error('queue.error', { err: error });
  });
  // Its text can name anything, so only the fact is logged.
  boss.on('warning', () => {
    log.warn('queue.warning');
  });

  const deps = {
    labs,
    queue,
    opener: createEmailOpener(options.outboxSecret),
    sender: options.sender,
  };
  const email: JobHandler = {
    run: (job, jobId) => sendEmail(deps, job, jobId),
    giveUp: (job, jobId) => giveUpEmail(deps, job, jobId),
  };

  const { reports } = options;
  const report: JobHandler | null = reports && {
    run: (job, jobId) =>
      job.topic === INVOICE_TOPIC
        ? renderInvoice({ labs, storage: reports.storage }, job, jobId)
        : renderReport(
            {
              labs,
              storage: reports.storage,
              codes: createCheckCodes(reports.checkKey, reports.webUrl),
            },
            job,
            jobId,
          ),
    giveUp: (job, jobId) => giveUpPdf(labs, job, jobId),
  };

  const upkeep = createUpkeep(queue);
  const maintenance = upkeepHandler({
    upkeep,
    labs,
    anchors: options.anchorStorage && s3AnchorStore(options.anchorStorage),
    files: options.sweepStorage,
    pictures: options.eraseStorage,
    sealer: createEmailSealer(options.outboxSecret),
    webUrl: reports?.webUrl ?? null,
    log,
  });
  const notSetUp: UpkeepTopic[] = [
    ...(options.anchorStorage ? [] : (['upkeep.anchor'] as const)),
    ...(options.sweepStorage ? [] : (['upkeep.sweep'] as const)),
    ...(options.eraseStorage ? [] : (['upkeep.erase'] as const)),
    ...(reports ? [] : (['upkeep.money'] as const)),
  ];

  try {
    await Promise.all([labs.verifyLogin(), queue.verifyLogin()]);
    await boss.start();
    await boss.work(
      EMAIL_QUEUE,
      {
        includeMetadata: true,
        perJobResults: true,
        pollingIntervalSeconds: pollSeconds,
        localConcurrency: EMAIL_WORKERS,
        groupConcurrency: EMAIL_WORKERS_PER_LAB,
      },
      (jobs) => Promise.all(jobs.map((job) => runJob(email, log, job))),
    );
    if (report) {
      await boss.work(
        REPORT_QUEUE,
        {
          includeMetadata: true,
          perJobResults: true,
          pollingIntervalSeconds: pollSeconds,
          localConcurrency: REPORT_WORKERS,
          groupConcurrency: REPORT_WORKERS_PER_LAB,
        },
        (jobs) => Promise.all(jobs.map((job) => runJob(report, log, job))),
      );
    }
    await boss.work(
      MAINTENANCE_QUEUE,
      { includeMetadata: true, perJobResults: true, pollingIntervalSeconds: pollSeconds },
      (jobs) => Promise.all(jobs.map((job) => runJob(maintenance, log, job))),
    );
  } catch (error) {
    await boss.stop({ graceful: false }).catch(() => undefined);
    await closeAll();
    throw error;
  }

  const relay = startRelay(
    () => relayOnce(boss, queue, log),
    log,
    pollSeconds * 1000,
    'relay.failed',
    options.onPass,
  );
  const clock = startRelay(
    upkeepClock(upkeep, log, new Set(notSetUp)),
    log,
    pollSeconds * CLOCK_EVERY * 1000,
    'upkeep.clock_failed',
  );
  log.info('worker.started');

  return {
    async stop() {
      await Promise.all([relay.stop(), clock.stop()]);
      await boss.stop({ graceful: true, timeout: STOP_MS });
      await closeAll();
      log.info('worker.stopped');
    },
  };
}
