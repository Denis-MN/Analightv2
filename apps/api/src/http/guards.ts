// Who is calling, and may they use this lab (doc 05 section 2, CTL-10, CTL-11).
//
// The API asks two questions on every route that isn't public:
//   * Authenticator: which user sent this request? P0-07 answers it from the
//     session cookie (identity/sessions.ts).
//   * MembershipSource: is this user an active member of this lab, and what
//     may they do there? P0-08 answers it from memberships, through
//     withTenant() (tenancy/memberships.ts).
// The route runner (routes.ts) applies the answers. Handlers never see a lab
// the user isn't an active member of.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Permission, RoleKey, TenantStatus } from '@labflow/contracts';

export interface Session {
  readonly userId: string;
  readonly sessionId: string;
  readonly state: 'mfa_pending' | 'active' | 'locked';
  /** 2 once an MFA code was accepted in this session. */
  readonly aal: 1 | 2;
  readonly createdAt: Date;
  /** When the last MFA code was accepted in this session. Step-up needs it within 15 minutes. */
  readonly mfaVerifiedAt: Date | null;
  readonly sharedComputer: boolean;
  readonly expiresAt: Date;
  /** Before this request. */
  readonly lastActivityAt: Date;
  /** Minutes without activity before it locks. */
  readonly idleMinutes: number;
  /** The database clock when the session was read, so all comparisons use one clock. */
  readonly now: Date;
}

export interface Authenticator {
  /** The reply lets the session manager rotate or clear the cookie. */
  authenticate(request: FastifyRequest, reply: FastifyReply): Promise<Session | null>;
  /** Locks a session that sat idle too long for the lab it now asks for (SEC-C-65). */
  lockIdle(request: FastifyRequest, session: Session): Promise<void>;
}

/** Step-up needs an MFA code accepted within this many seconds (REQ-ACC-16, SEC-B-07). */
export const STEP_UP_SECONDS = 15 * 60;

export function isMfaFresh(session: Session): boolean {
  if (!session.mfaVerifiedAt) return false;
  return session.now.getTime() - session.mfaVerifiedAt.getTime() <= STEP_UP_SECONDS * 1000;
}

export interface Membership {
  readonly membershipId: string;
  readonly tenantStatus: TenantStatus;
  readonly roles: ReadonlySet<RoleKey>;
  readonly permissions: ReadonlySet<Permission>;
  /** "Sign out of this lab" (SEC-B-12): sessions created before this can't use the lab. */
  readonly labSignoutAt: Date | null;
  /** Minutes without activity this lab allows (REQ-SET-08). */
  readonly labIdleMinutes: number;
  /** The lab asks everyone for two-step sign in, whatever their role (REQ-SET-08). */
  readonly labRequiresMfa: boolean;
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

/** Nobody is a member of any lab. For unit tests of routes outside labs. */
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
