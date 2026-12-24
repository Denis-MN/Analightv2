// Starts the worker (P0-10a). `pnpm --filter @labflow/worker dev` locally.
import { loadConfig } from './config.js';
import { notSending } from './email.js';
import { createLogger } from './log.js';
import { startWorker } from './worker.js';

const log = createLogger((line) => process.stdout.write(line));
const worker = await startWorker({ ...loadConfig(process.env), sender: notSending, log });
// Emails are dropped until the mail server adapter lands (P0-11).
log.warn('email.not_sending');

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    worker.stop().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}
