// One small rule for each thing that changes on the way (architecture/09 and 17). No I/O.
import type { LegacyInvoice, Role } from './legacy.js';

const DAY_MS = 86_400_000;
/** Results older than this are closed (D-22, REQ-MIG-04). */
export const OPEN_DAYS = 30;

/** Cents, rounded half up (L4). `rounded` when the old value had more than 2 decimals of worth. */
export function cents(value: string): { readonly cents: bigint; readonly rounded: boolean } {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!m) throw new Error('not an amount of money');
  const [, minus, whole = '0', part = ''] = m;
  const two = BigInt(whole + part.slice(0, 2).padEnd(2, '0'));
  const rest = part.slice(2);
  const up = rest !== '' && rest.charAt(0) >= '5' ? 1n : 0n;
  const size = two + up;
  return { cents: minus ? -size : size, rounded: /[1-9]/.test(rest) };
}
export const money = (value: bigint): string => {
  const size = (value < 0n ? -value : value).toString().padStart(3, '0');
  return `${value < 0n ? '-' : ''}${size.slice(0, -2)}.${size.slice(-2)}`;
};

export type Sex = 'male' | 'female' | 'other' | 'unknown';
/** null: nobody decided yet what this word means (L12). */
export function sexOf(gender: string): Sex | null {
  const word = gender.trim().toLowerCase();
  if (['m', 'male'].includes(word)) return 'male';
  if (['f', 'female'].includes(word)) return 'female';
  if (word === 'other') return 'other';
  if (['', 'unknown'].includes(word)) return 'unknown';
  return null;
}

const ROLES = {
  super_admin: 'lab_admin',
  finance_admin: 'finance_officer',
  lab_technician: 'lab_technician',
  doctor: 'pathologist',
} as const satisfies Record<Role, string>;
export const roleOf = (role: Role): (typeof ROLES)[Role] => ROLES[role];

/** REQ-MIG-13. */
export const modeOf = (type: LegacyInvoice['invoice_type']): 'cash' | 'credit' =>
  type === 'cash' ? 'cash' : 'credit';
/** One provider for one name, however it was typed. */
export const providerKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** REQ-MIG-04: closed when it is on a report or older than 30 days. */
export const resultState = (
  enteredAt: string,
  onReport: boolean,
  now: string,
): 'released' | 'entered' =>
  onReport || Date.parse(now) - Date.parse(enteredAt) > OPEN_DAYS * DAY_MS ? 'released' : 'entered';

/** The day in Kenya, which has no summer time. */
export const dayOf = (at: string): string =>
  new Date(Date.parse(at) + 3 * 3_600_000).toISOString().slice(0, 10);

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  apos: "'",
  nbsp: ' ',
};
const COMMENT = /<!--[\s\S]*?-->/y;
const TAG = /<(\/?)([a-z][a-z0-9-]*)(?:[\s/][^<>]*)?>/iy;
/** What comes in place of a tag, so that two paragraphs don't become one word. */
const NEW_LINE = new Set(['br', '/p', '/div', '/li']);
/** One walk along the text, from one "<" to the next. */
function withoutTags(text: string): string {
  let out = '';
  let at = 0;
  while (at < text.length) {
    const open = text.indexOf('<', at);
    if (open < 0) break;
    out += text.slice(at, open);
    COMMENT.lastIndex = TAG.lastIndex = open;
    const tag = TAG.exec(text);
    if (!tag) {
      // A comment goes. Any other "<" is only a sign, as in "WBC < 4".
      const comment = COMMENT.test(text);
      if (!comment) out += '<';
      at = comment ? COMMENT.lastIndex : open + 1;
      continue;
    }
    at = TAG.lastIndex;
    const name = (tag[2] ?? '').toLowerCase();
    if (NEW_LINE.has(`${tag[1] ?? ''}${name}`)) out += '\n';
    if (tag[1] === '' && (name === 'script' || name === 'style')) {
      // What is in there was never for reading.
      const end = text.toLowerCase().indexOf(`</${name}`, at);
      if (end >= 0) at = end;
    }
  }
  return out + text.slice(at);
}
/**
 * Words without markup (REQ-MIG-12, MA-04). What an entity spelled out is text from then on, so
 * it runs again until nothing is left to take. v2 shows text as text in any case (SEC-B-20).
 */
export function plainText(value: string): { readonly text: string; readonly changed: boolean } {
  let text = value;
  for (;;) {
    const next = withoutTags(text).replace(
      /&(amp|lt|gt|quot|#39|apos|nbsp);/g,
      (_, name: string) => ENTITIES[name] ?? '',
    );
    if (next === text) break;
    text = next;
  }
  // Nothing that could still start a tag, closed or not (security/72). A space and not a cut:
  // "a<b" in a note must not become "ab".
  text = text.replace(/<(?=[a-z/!?])/gi, '< ');
  return { text: text === value ? value : text.trim(), changed: text !== value };
}

/** "ANL-0042": 42. null for anything else. */
export const patientNumber = (value: string): number | null => {
  const m = /^ANL-(\d{4,9})$/.exec(value);
  return m ? Number(m[1]) : null;
};
/** "INV-2026-0042": that year and 42. */
export const invoiceNumber = (
  value: string,
): { readonly year: number; readonly number: number } | null => {
  const m = /^INV-(\d{4})-(\d{4,9})$/.exec(value);
  return m ? { year: Number(m[1]), number: Number(m[2]) } : null;
};

/** The key inside a bucket, from a key or a full address (M4). null when it is neither. */
export function storageKey(value: string, bucket: string): string | null {
  let path = value;
  if (/^https?:/i.test(value)) {
    const at = value.indexOf(`/${bucket}/`);
    if (at < 0) return null;
    path = value.slice(at + bucket.length + 2).replace(/[?#].*$/, '');
    try {
      path = decodeURIComponent(path);
    } catch {
      return null;
    }
  }
  return path === '' || path.startsWith('/') || path.split('/').includes('..') ? null : path;
}
