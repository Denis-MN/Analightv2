// Words for role keys. For display only: what a person may do comes from
// permissions, never from a role name (REQ-ACC-04).
import { ROLE_LABELS, type RoleKey } from '@labflow/contracts';

export const roleNames = (roles: readonly RoleKey[]): string =>
  roles.map((r) => ROLE_LABELS[r]).join(', ');

export function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = Array.from(words[0] ?? '')[0] ?? '';
  const last = words.length > 1 ? (Array.from(words.at(-1) ?? '')[0] ?? '') : '';
  return `${first}${last}`.toUpperCase();
}
