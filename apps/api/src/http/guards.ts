// Who is calling, and may they use this lab (doc 05 section 2, CTL-10, CTL-11).
//
// The API asks two questions on every route that isn't public:
//   * Authenticator: which user sent this request? P0-07 answers it from the
//     session cookie. Until then nobody is signed in, so every non-public
//     route returns 401.
//   * MembershipSource: is this user an active member of this lab, and what
//     may they do there? P0-08 answers it from memberships, through
//     withTenant(). Until then nobody is a member of any lab.
// The route runner (routes.ts) applies the answers. Handlers never see a lab
// the user isn't an active member of.
import type { FastifyRequest } from 'fastify';
import type { Permission, TenantStatus } from '@labflow/contracts';

export interface Session {
  readonly userId: string;
}

export interface Authenticator {
  authenticate(request: FastifyRequest): Promise<Session | null>;
}

export interface Membership {
  readonly membershipId: string;
  readonly tenantStatus: TenantStatus;
  readonly permissions: ReadonlySet<Permission>;
}

export interface MembershipQuery {
  readonly userId: string;
  /** From the URL path, already checked to be a UUID. */
  readonly labId: string;
  readonly requestId: string;
}

export interface MembershipSource {
  /** The user's active membership in the lab, or null. */
  find(query: MembershipQuery): Promise<Membership | null>;
}

/** Until P0-07: nobody is signed in. */
export const noSessions: Authenticator = { authenticate: () => Promise.resolve(null) };

/** Until P0-08: nobody is a member of any lab. */
export const noMemberships: MembershipSource = { find: () => Promise.resolve(null) };

export type LabAccess = 'open' | 'read_only' | 'hidden';

/**
 * What a lab's status allows (doc 05 section 1). Deactivated and closed labs
 * look like labs that don't exist. Suspended and restoring labs are read only.
 * Which members may sign in to a suspended lab is decided by the
 * MembershipSource (lab admins only, P0-08).
 */
export function labAccess(status: TenantStatus, method: string): LabAccess {
  switch (status) {
    case 'active':
    case 'pending_review':
      return 'open';
    case 'suspended':
    case 'restoring':
      return method === 'GET' ? 'open' : 'read_only';
    case 'deactivated':
    case 'closed':
      return 'hidden';
  }
}
