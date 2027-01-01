// Every job the worker knows, and the check each one passes before any work
// (REQ-TEN-06, architecture/23 section 3). A topic that isn't here is refused.
// Platform topics are the only ones that may run without a lab, and this list
// is the only place to add one.
import { z } from 'zod';
import { IDENTITY_TOPIC, INVITATION_TOPIC, INVOICE_TOPIC, REPORT_TOPIC } from '@labflow/db/worker';

export const EMAIL_QUEUE = 'email';
/** Every PDF we draw: reports and invoices. */
export const REPORT_QUEUE = 'reports';
export const DEAD_QUEUE = 'dead';
export const MAINTENANCE_QUEUE = 'maintenance';

export const LAB_TOPICS = [INVITATION_TOPIC, REPORT_TOPIC, INVOICE_TOPIC] as const;
/** Upkeep (P0-10b). When each runs is in jobs.upkeep, not here. */
export const UPKEEP_TOPICS = [
  'upkeep.tidy',
  'upkeep.partitions',
  'upkeep.anchor',
  'upkeep.sweep',
  'upkeep.erase',
  'upkeep.money',
] as const;
export const PLATFORM_TOPICS = [IDENTITY_TOPIC, ...UPKEEP_TOPICS] as const;

export type LabTopic = (typeof LAB_TOPICS)[number];
export type PlatformTopic = (typeof PLATFORM_TOPICS)[number];
export type UpkeepTopic = (typeof UPKEEP_TOPICS)[number];

export const isUpkeepTopic = (topic: string): topic is UpkeepTopic =>
  (UPKEEP_TOPICS as readonly string[]).includes(topic);

/** Only ids and the topic. Strict: any other field refuses the job. */
const Payload = z.union([
  z.strictObject({ topic: z.enum(LAB_TOPICS), tenantId: z.uuid(), outboxId: z.uuid() }),
  z.strictObject({ topic: z.enum(PLATFORM_TOPICS), outboxId: z.uuid() }),
]);
export type JobPayload = z.infer<typeof Payload>;

export function parsePayload(data: unknown): JobPayload | null {
  const parsed = Payload.safeParse(data);
  return parsed.success ? parsed.data : null;
}

const QUEUES: Readonly<Record<string, string>> = {
  [INVITATION_TOPIC]: EMAIL_QUEUE,
  [IDENTITY_TOPIC]: EMAIL_QUEUE,
  [REPORT_TOPIC]: REPORT_QUEUE,
  [INVOICE_TOPIC]: REPORT_QUEUE,
};

/** The queue for a topic, or null when the worker doesn't know it. */
export function queueFor(topic: string): string | null {
  if (isUpkeepTopic(topic)) return MAINTENANCE_QUEUE;
  return Object.hasOwn(QUEUES, topic) ? (QUEUES[topic] ?? null) : null;
}
