// The one wrapper every job runs in (REQ-TEN-06, architecture/23 section 3).
//
// It checks the payload before any work, and it never throws: pg-boss would
// store the exception's message on the job, and a message can hold an address or
// a mail server's answer. What it stores and logs is a fixed code.
import type { JobResult } from 'pg-boss';
import type { Logger } from './log.js';
import { JobRefused } from './refused.js';
import { parsePayload, type JobPayload } from './topics.js';

export interface QueuedJob {
  readonly id: string;
  readonly data: unknown;
  /** Tries already used. */
  readonly retryCount: number;
  readonly retryLimit: number;
}

export interface JobHandler {
  /** An outcome code for the log, or null when there was nothing left to do. */
  run(job: JobPayload, jobId: string): Promise<string | null>;
  /** Called once, when the job won't run again. */
  giveUp(job: JobPayload, jobId: string): Promise<void>;
}

export async function runJob(
  handler: JobHandler,
  log: Logger,
  queued: QueuedJob,
): Promise<JobResult> {
  const jobId = queued.id;
  const dead = (code: string): JobResult => ({ id: jobId, status: 'deadletter', output: { code } });

  const job = parsePayload(queued.data);
  if (!job) {
    // Its topic as it stands; redact() drops anything that isn't an event name.
    const topic = (queued.data as { topic?: unknown } | null)?.topic;
    log.error('job.refused', { jobId, topic, code: 'BAD_PAYLOAD' });
    return dead('BAD_PAYLOAD');
  }

  const ids = { jobId, topic: job.topic, ...('tenantId' in job ? { tenantId: job.tenantId } : {}) };
  const giveUp = async (): Promise<void> => {
    try {
      await handler.giveUp(job, jobId);
    } catch (error) {
      log.error('job.give_up_failed', { ...ids, err: error });
    }
  };

  try {
    const outcome = await handler.run(job, jobId);
    log.info('job.completed', { ...ids, code: (outcome ?? 'already_done').toUpperCase() });
    return { id: jobId, status: 'completed' };
  } catch (error) {
    if (error instanceof JobRefused) {
      log.error('job.refused', { ...ids, code: error.code });
      await giveUp();
      return dead(error.code);
    }
    if (queued.retryCount >= queued.retryLimit) {
      log.error('job.gave_up', { ...ids, err: error });
      await giveUp();
      return dead('OUT_OF_RETRIES');
    }
    log.warn('job.failed', { ...ids, count: queued.retryCount + 1, err: error });
    return { id: jobId, status: 'failed', output: { code: 'JOB_FAILED' } };
  }
}
