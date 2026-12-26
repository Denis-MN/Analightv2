// Who may use which lab (P0-08, REQ-ACC-01, ACC-02, ACC-11, doc 05 §1 and §2).
//
// Read fresh on every request, inside withTenant() with the lab from the URL,
// so a suspension or removal takes effect on the member's next request on
// every server (REQ-ACC-11). Nothing is cached.
import {
  ADDON_PERMISSIONS,
  permissionsOf,
  refusedAddon,
  ROLE_KEYS,
  TENANT_STATUSES,
  type AddonPermission,
  type RoleKey,
  type TenantStatus,
} from '@labflow/contracts';
import { tenancy, type Database } from '@labflow/db';
import type { Membership, MembershipSource } from '../http/guards.js';

const isRole = (r: string): r is RoleKey => (ROLE_KEYS as readonly string[]).includes(r);
const isAddon = (p: string): p is AddonPermission =>
  (ADDON_PERMISSIONS as readonly string[]).includes(p);
const isStatus = (s: string): s is TenantStatus =>
  (TENANT_STATUSES as readonly string[]).includes(s);

export function createMembershipSource(database: Database): MembershipSource {
  return {
    async find(query): Promise<Membership | null> {
      const own = await database.withTenant(
        { tenantId: query.labId, userId: query.userId, requestId: query.requestId },
        (tx) => tenancy.findOwnMembership(tx),
      );
      if (own?.status !== 'active' || !isStatus(own.tenantStatus)) return null;
      const roles = new Set(own.roles.filter(isRole));
      // A suspended lab lets its Lab Admins in, read only, and nobody else (doc 05 §1).
      if (own.tenantStatus === 'suspended' && !roles.has('lab_admin')) return null;
      // Their roles, and extra permissions that have not ended. The rules are
      // checked again here, so nothing that slipped in is ever used (REQ-ACC-23).
      const permissions = permissionsOf(roles);
      for (const p of own.addons) {
        if (isAddon(p) && !refusedAddon(roles, p)) permissions.add(p);
      }
      return {
        membershipId: own.membershipId,
        tenantStatus: own.tenantStatus,
        roles,
        permissions,
        labSignoutAt: own.labSignoutAt,
        labIdleMinutes: own.labIdleMinutes,
        labRequiresMfa: own.labRequiresMfa,
      };
    },
  };
}
