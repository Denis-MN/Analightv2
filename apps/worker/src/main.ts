// Starts the worker (P0-10a). `pnpm --filter @labflow/worker dev` locally.
import { loadConfig } from './config.js';
import { touch } from './heartbeat.js';
import { createLogger } from './log.js';
import { smtpSender } from './smtp.js';
import { startWorker } from './worker.js';

const log = createLogger((line) => process.stdout.write(line));
const { mail, ...config } = loadConfig(process.env);
const heartbeat = process.env['WORKER_HEARTBEAT_FILE'];
const worker = await startWorker({
  ...config,
  sender: smtpSender(mail),
  log,
  ...(heartbeat
    ? {
        onPass: () => {
          touch(heartbeat);
        },
      }
    : {}),
});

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
