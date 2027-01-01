// Worker-only API of @labflow/db (P0-10a, security/21 Q6). Import it as
// @labflow/db/worker. A lint rule refuses it, and pg-boss, outside apps/worker,
// so the API can't open a job context or reach the queue even by mistake.
export { createWorkerDatabase, type LabJob, type WorkerDatabase } from './tenant/with-lab-job.js';
export {
  createQueueConnection,
  type IdentityEmailRow,
  type JobPointer,
  type QueueConnection,
  type SqlRunner,
} from './client/queue.js';
export { createUpkeep, type ChainState, type Upkeep, type UpkeepHealth } from './client/upkeep.js';
export { pictureErased, picturesToErase } from './visits/erased-pictures.js';
export { REPORT_TOPIC } from './reports/store.js';
export { INVOICE_TOPIC } from './billing/documents.js';
export { recordedKeys, sweepAllowed } from './files/sweep.js';
export {
  createEmailOpener,
  IDENTITY_TOPIC,
  INVITATION_TOPIC,
  type Email,
  type EmailOpener,
} from './outbox/email.js';
export { finishOutbox, lockOutbox, type Outcome, type OutboxRow } from './outbox/store.js';
