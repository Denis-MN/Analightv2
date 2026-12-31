// The wrapper every job runs in (P0-10a, REQ-TEN-06, architecture/23 section 3).
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../src/log.js';
import { JobRefused } from '../src/refused.js';
import { startRelay } from '../src/relay.js';
import { runJob, type JobHandler, type QueuedJob } from '../src/run-job.js';
import { queueFor } from '../src/topics.js';

const LAB = randomUUID();
const OUTBOX = randomUUID();
const GOOD = { topic: 'email.invitation', tenantId: LAB, outboxId: OUTBOX };

function setup(run: JobHandler['run'] = () => Promise.resolve('done')) {
  const lines: string[] = [];
  const handler = { run: vi.fn(run), giveUp: vi.fn(() => Promise.resolve()) };
  return { handler, lines, log: createLogger((l) => lines.push(l)) };
}

const job = (data: unknown, retryCount = 0): QueuedJob => ({
  id: OUTBOX,
  data,
  retryCount,
  retryLimit: 8,
});

describe('no lab, no job (REQ-TEN-06)', () => {
  it.each<[string, unknown]>([
    ['no lab', { topic: 'email.invitation', outboxId: OUTBOX }],
    ['a null lab', { ...GOOD, tenantId: null }],
    ['a malformed lab', { ...GOOD, tenantId: 'lab-1' }],
    ['a malformed outbox id', { ...GOOD, outboxId: '1' }],
    ['a topic nobody knows', { ...GOOD, topic: 'report.unknown' }],
    ['a platform topic with a lab', { ...GOOD, topic: 'email.identity' }],
    ['an extra field', { ...GOOD, to: 'someone@example.test' }],
    ['no payload', null],
    ['text', 'email.invitation'],
  ])('refuses a job with %s, without running or retrying it', async (_name, data) => {
    const { handler, log, lines } = setup();
    const result = await runJob(handler, log, job(data));
    expect(result).toEqual({ id: OUTBOX, status: 'deadletter', output: { code: 'BAD_PAYLOAD' } });
    expect(handler.run).not.toHaveBeenCalled();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ level: 'error', msg: 'job.refused' });
    expect(lines[0]).not.toContain('example.test');
  });

  it('runs a lab job, and a platform job without a lab', async () => {
    const { handler, log } = setup();
    expect((await runJob(handler, log, job(GOOD))).status).toBe('completed');
    const platform = { topic: 'email.identity', outboxId: OUTBOX };
    expect((await runJob(handler, log, job(platform))).status).toBe('completed');
    expect(handler.run.mock.calls).toEqual([
      [GOOD, OUTBOX],
      [platform, OUTBOX],
    ]);
    expect(handler.giveUp).not.toHaveBeenCalled();
  });
});

describe('failures', () => {
  const secret = 'smtp said: no such user someone@example.test';
  const boom = (): Promise<never> => Promise.reject(new Error(secret));

  it('retries, and stores and logs a fixed code instead of the message', async () => {
    const { handler, log, lines } = setup(boom);
    const result = await runJob(handler, log, job(GOOD, 7));
    expect(result).toEqual({ id: OUTBOX, status: 'failed', output: { code: 'JOB_FAILED' } });
    expect(handler.giveUp).not.toHaveBeenCalled();
    expect(lines.join('')).not.toContain('example.test');
    expect(lines.join('')).not.toContain('smtp said');
  });

  it('gives up on the last try', async () => {
    const { handler, log } = setup(boom);
    const result = await runJob(handler, log, job(GOOD, 8));
    expect(result).toMatchObject({ status: 'deadletter', output: { code: 'OUT_OF_RETRIES' } });
    expect(handler.giveUp).toHaveBeenCalledExactlyOnceWith(GOOD, OUTBOX);
  });

  it('never retries a refused job', async () => {
    const { handler, log } = setup(() => Promise.reject(new JobRefused('OUTBOX_NOT_FOUND')));
    const result = await runJob(handler, log, job(GOOD));
    expect(result).toMatchObject({ status: 'deadletter', output: { code: 'OUTBOX_NOT_FOUND' } });
    expect(handler.giveUp).toHaveBeenCalledOnce();
  });

  it('still settles the job when giving up fails too', async () => {
    const { handler, log, lines } = setup(boom);
    handler.giveUp.mockRejectedValue(new Error(secret));
    expect((await runJob(handler, log, job(GOOD, 8))).status).toBe('deadletter');
    expect(lines.join('')).toContain('job.give_up_failed');
    expect(lines.join('')).not.toContain('example.test');
  });
});

describe('the relay loop', () => {
  it('survives a failed pass, goes straight on after a full one, and stops at once', async () => {
    const { log, lines } = setup();
    const answers: (() => Promise<number>)[] = [
      () => Promise.reject(new Error('database away')),
      () => Promise.resolve(100),
      () => Promise.resolve(0),
    ];
    let passes = 0;
    const relay = startRelay(() => (answers[passes++] ?? (() => Promise.resolve(0)))(), log, 5);
    await vi.waitFor(() => {
      expect(passes).toBeGreaterThan(answers.length);
    });
    await relay.stop();
    const after = passes;
    await new Promise((r) => setTimeout(r, 20));
    expect(passes).toBe(after);
    expect(lines.join('')).toContain('relay.failed');
    expect(lines.join('')).not.toContain('database away');
  });

  it('knows no queue for an unknown topic, not even an inherited name', () => {
    expect(queueFor('email.invitation')).toBe('email');
    expect(queueFor('report.render')).toBe('reports');
    expect(queueFor('constructor')).toBeNull();
  });
});
