// Moves pointers from jobs.pending to pg-boss (architecture/23 section 3).
//
// Taking the pointers and adding the jobs is one transaction, so none is lost
// or added twice. The job id is the outbox id, which ties the queue, the outbox
// and the audit log together. Polls every 2 seconds: LISTEN doesn't work
// through a transaction-mode pooler (doc 11).
import type { PgBoss } from 'pg-boss';
import type { QueueConnection } from '@labflow/db/worker';
import type { Logger } from './log.js';
import { DEAD_QUEUE, queueFor } from './topics.js';

/** One pass. Returns how many pointers it moved. */
export function relayOnce(
  boss: Pick<PgBoss, 'send'>,
  queue: QueueConnection,
  log: Logger,
): Promise<number> {
  return queue.relay(async (pointers, tx) => {
    for (const p of pointers) {
      const target = queueFor(p.topic);
      if (!target) {
        log.error('relay.unknown_topic', { jobId: p.outboxId, topic: p.topic });
      }
      await boss.send(
        target ?? DEAD_QUEUE,
        {
          topic: p.topic,
          outboxId: p.outboxId,
          ...(p.tenantId ? { tenantId: p.tenantId } : {}),
        },
        // The group is what caps one lab's share of the workers.
        { id: p.outboxId, db: tx, ...(p.tenantId ? { group: { id: p.tenantId } } : {}) },
      );
    }
  });
}

export interface Relay {
  /** Resolves when the pass in progress, if any, has finished. */
  stop(): Promise<void>;
}

/**
 * Runs pass again and again until stopped. A failed pass is logged as event.
 * onPass runs after each one that worked.
 */
export function startRelay(
  pass: () => Promise<number>,
  log: Logger,
  intervalMs: number,
  event = 'relay.failed',
  onPass: () => void = () => undefined,
): Relay {
  let stopped = false;
  let wake: () => void = () => undefined;
  const loop = async (): Promise<void> => {
    while (!stopped) {
      let moved = 0;
      try {
        moved = await pass();
        onPass();
      } catch (error) {
        log.error(event, { err: error });
      }
      // A full pass may have left more behind, so go straight on.
      if (moved >= 100) continue;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, intervalMs);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
        if (stopped) wake();
      });
    }
  };
  const running = loop();
  return {
    async stop() {
      stopped = true;
      wake();
      await running;
    },
  };
}
