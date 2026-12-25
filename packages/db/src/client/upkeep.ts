// Upkeep calls, as labflow_jobs (P0-10b, architecture/23 section 6). Each is one
// listed definer function from migration 0008. They return counts, positions and
// hashes, never a row of a lab. Exported from @labflow/db/worker only.
import type { SqlRunner } from './queue.js';

/** Where a hash chain ends, and what a check of it found. */
export interface ChainState {
  /** Text, because a bigint may not fit a JavaScript number. */
  readonly seq: string;
  readonly hash: string;
  readonly problems: number;
  /** The hash now stored at the asked position. null: no such event. */
  readonly anchorHash: string | null;
}

export interface UpkeepHealth {
  readonly topic: string;
  readonly lastOkAt: Date | null;
  readonly overdue: boolean;
  readonly held: boolean;
}

export interface Upkeep {
  /** Queues every job that is due. Returns how many. */
  due(): Promise<number>;
  done(topic: string): Promise<void>;
  health(): Promise<UpkeepHealth[]>;
  /** No file sweep for 7 days. Only a person can end it sooner (SEC-B-42). */
  holdSweep(): Promise<void>;
  labIds(): Promise<string[]>;
  partitionMonthsLeft(): Promise<number>;
  ensurePartitions(): Promise<number>;
  checkLabChain(tenantId: string, anchorSeq: string): Promise<ChainState>;
  checkAuthChain(anchorSeq: string): Promise<ChainState>;
  tidyLab(tenantId: string): Promise<number>;
  tidyIdentity(): Promise<number>;
}

export function createUpkeep(db: SqlRunner): Upkeep {
  const one = async (text: string, values: unknown[] = []): Promise<Record<string, unknown>> => {
    const row = (await db.executeSql(text, values)).rows[0];
    if (!row) throw new Error('upkeep function returned nothing');
    return row;
  };
  const count = async (call: string, values: unknown[] = []): Promise<number> =>
    Number((await one(`SELECT ${call} AS n`, values))['n']);
  const chain = async (call: string, values: unknown[]): Promise<ChainState> => {
    const r = (await one(
      `SELECT seq::text AS seq, hash, problems, anchor_hash FROM ${call}`,
      values,
    )) as { seq: string; hash: string; problems: number; anchor_hash: string | null };
    return { seq: r.seq, hash: r.hash, problems: r.problems, anchorHash: r.anchor_hash };
  };

  return {
    due: () => count('jobs.upkeep_due()'),
    done: async (topic) => {
      await db.executeSql('SELECT jobs.upkeep_done($1)', [topic]);
    },
    health: async () => {
      const { rows } = await db.executeSql(
        'SELECT topic, last_ok_at, overdue, held FROM jobs.upkeep_health()',
      );
      return (
        rows as { topic: string; last_ok_at: Date | null; overdue: boolean; held: boolean }[]
      ).map((r) => ({
        topic: r.topic,
        lastOkAt: r.last_ok_at,
        overdue: r.overdue,
        held: r.held,
      }));
    },
    holdSweep: async () => {
      await db.executeSql('SELECT jobs.hold_sweep()');
    },
    labIds: async () => {
      const { rows } = await db.executeSql('SELECT id FROM jobs.lab_ids() AS id');
      return (rows as { id: string }[]).map((r) => r.id);
    },
    partitionMonthsLeft: () => count('jobs.partition_months_left()'),
    ensurePartitions: () => count('jobs.ensure_partitions()'),
    checkLabChain: (tenantId, anchorSeq) =>
      chain('jobs.check_lab_chain($1, $2)', [tenantId, anchorSeq]),
    checkAuthChain: (anchorSeq) => chain('jobs.check_auth_chain($1)', [anchorSeq]),
    tidyLab: (tenantId) => count('jobs.tidy_lab($1)', [tenantId]),
    tidyIdentity: () => count('jobs.tidy_identity()'),
  };
}
