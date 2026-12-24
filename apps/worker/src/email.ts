// Sends one email from an outbox row (P0-10a, architecture/23 section 4,
// security/21 Q4, REQ-CMP-04).
//
// The row stays locked from the read to the finish, in one transaction, so two
// workers can't both send it. Finishing erases the sealed details. A crash
// between sending and COMMIT can send an email twice, with the same link.
import { tenancy } from '@labflow/db';
import {
  finishOutbox,
  lockOutbox,
  type Email,
  type EmailOpener,
  type Outcome,
  type QueueConnection,
  type WorkerDatabase,
} from '@labflow/db/worker';
import { JobRefused } from './refused.js';
import type { JobPayload } from './topics.js';

export interface EmailSender {
  /** Must give up well inside 30 seconds: the row is locked meanwhile. */
  send(email: Email): Promise<void>;
}

/** Until P0-11: accepts and drops every message. */
export const notSending: EmailSender = { send: () => Promise.resolve() };

export interface EmailDeps {
  readonly labs: WorkerDatabase;
  readonly queue: QueueConnection;
  readonly opener: EmailOpener;
  readonly sender: EmailSender;
}

interface Row {
  readonly sealed: string | null;
  readonly finished: boolean;
  readonly expired: boolean;
}

/** What happened to the row, or null when an earlier run already finished it. */
async function deliver(
  deps: EmailDeps,
  job: JobPayload,
  row: Row | null,
  stillWanted: () => Promise<Outcome | null>,
): Promise<Outcome | null> {
  // No such row in this lab: a wrong id, or another lab's (RLS hides it).
  if (!row) throw new JobRefused('OUTBOX_NOT_FOUND');
  if (row.finished) return null;
  if (row.expired) return 'expired';
  const stop = await stillWanted();
  if (stop) return stop;
  const email = row.sealed ? deps.opener.open(job.outboxId, job.topic, row.sealed) : null;
  if (!email) throw new JobRefused('SEALED_UNREADABLE');
  await deps.sender.send(email);
  return 'done';
}

export async function sendEmail(
  deps: EmailDeps,
  job: JobPayload,
  jobId: string,
): Promise<Outcome | null> {
  let outcome: Outcome | null = null;
  if (!('tenantId' in job)) {
    await deps.queue.settleIdentityEmail(job.outboxId, async (row) => {
      outcome = await deliver(deps, job, row, () => Promise.resolve(null));
      return outcome;
    });
    return outcome;
  }
  return deps.labs.withLabJob({ tenantId: job.tenantId, jobId }, async (db) => {
    const row = await lockOutbox(db, job.outboxId, job.topic);
    const result = await deliver(deps, job, row, async () => {
      const invitation = row ? await tenancy.getInvitation(db, row.refId) : null;
      return invitation?.status === 'pending' ? null : 'cancelled';
    });
    if (result) await finishOutbox(db, job.outboxId, job.topic, result);
    return result;
  });
}

/** The job won't run again: erase what the row holds. */
export async function giveUpEmail(
  deps: Pick<EmailDeps, 'labs' | 'queue'>,
  job: JobPayload,
  jobId: string,
): Promise<void> {
  if (!('tenantId' in job)) {
    await deps.queue.settleIdentityEmail(job.outboxId, () => Promise.resolve('gave_up'));
    return;
  }
  await deps.labs.withLabJob({ tenantId: job.tenantId, jobId }, (db) =>
    finishOutbox(db, job.outboxId, job.topic, 'gave_up'),
  );
}
