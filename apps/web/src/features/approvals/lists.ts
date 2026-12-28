// The lists of the approvals page (W-09). On its own, so the router can read an
// address without loading the page.
import type { QueueList } from '../../shared/data/results.js';

export const APPROVAL_LISTS = [
  'check',
  'approve',
  'returned',
  'approved',
] as const satisfies readonly QueueList[];
