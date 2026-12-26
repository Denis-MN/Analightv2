// Tenancy core store (P0-08, REQ-ACC-01, 02, 06, 08 to 11, SET-01, SET-06).
//
// Every function takes the TenantDb of a withTenant() transaction. The lab
// comes from RLS and the acting user from the context, so nothing here takes
// a lab id from a caller. The identity functions called here act only on the
// lab that withTenant() set (migration 0004 section 8).
import { sql } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';

export type MembershipStatus = 'active' | 'suspended' | 'removed';
export type InvitationStatus = 'pending' | 'accepted' | 'revoked';

export interface OwnMembership {
  readonly membershipId: string;
  readonly status: MembershipStatus;
  readonly labSignoutAt: Date | null;
  readonly joinedAt: Date;
  readonly tenantStatus: string;
  /** This lab asks everyone for two-step sign in (REQ-SET-08). */
  readonly labIdleMinutes: number;
  readonly labRequiresMfa: boolean;
  readonly roles: readonly string[];
}

export interface Lab {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly status: string;
  readonly licenceNumber: string | null;
  readonly licenceReviewRequired: boolean;
  readonly phone: string | null;
  readonly email: string | null;
  readonly address: string | null;
  readonly city: string | null;
  readonly poBox: string | null;
  readonly countryCode: string;
  readonly currency: string;
  readonly timezone: string;
  readonly version: number;
}

/** Fields left out or undefined are not changed. */
export type LabChanges = {
  readonly [
    K in keyof Pick<
      Lab,
      | 'name'
      | 'licenceNumber'
      | 'phone'
      | 'email'
      | 'address'
      | 'city'
      | 'poBox'
      | 'countryCode'
      | 'currency'
      | 'timezone'
    >
  ]?: Lab[K] | undefined;
};

export interface Member {
  readonly id: string;
  readonly userId: string;
  readonly fullName: string;
  readonly email: string;
  readonly mfaEnabled: boolean;
  readonly status: MembershipStatus;
  readonly roles: readonly string[];
  readonly displayName: string | null;
  readonly title: string | null;
  readonly registrationNumber: string | null;
  readonly joinedAt: Date;
  readonly version: number;
}

export type MemberChanges = {
  readonly [K in 'displayName' | 'title' | 'registrationNumber']?: Member[K] | undefined;
};

export interface Invitation {
  readonly id: string;
  readonly email: string;
  readonly roles: readonly string[];
  readonly status: InvitationStatus;
  readonly invitedBy: string;
  readonly expiresAt: Date;
  readonly createdAt: Date;
}

const at = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));
const atOrNull = (v: unknown): Date | null => (v === null || v === undefined ? null : at(v));
const str = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : JSON.stringify(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : str(v));
/** Postgres arrays of enums arrive as '{a,b}' text from the driver. */
const list = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.map(str);
  const s = typeof v === 'string' ? v : '';
  const inner = s.replace(/^\{|\}$/g, '');
  return inner === '' ? [] : inner.split(',');
};

type Row = Record<string, unknown>;

async function rows(tx: TenantDb, query: ReturnType<typeof sql>): Promise<Row[]> {
  return (await tx.execute<Row>(query)).rows;
}

// Membership of the signed-in user -------------------------------------------------------

/** The calling user's membership in the current lab, whatever its status. */
export async function findOwnMembership(tx: TenantDb): Promise<OwnMembership | null> {
  const [r] = await rows(
    tx,
    sql`SELECT m.id, m.status, m.lab_signout_at, m.joined_at, t.status AS tenant_status,
               coalesce(bool_or(s.require_mfa), false) AS lab_requires_mfa,
               coalesce(min(s.idle_minutes), 15) AS lab_idle_minutes,
               coalesce(array_agg(r.role::text ORDER BY r.role) FILTER (WHERE r.id IS NOT NULL), '{}') AS roles
          FROM app.memberships m
          JOIN app.tenants t ON t.id = m.tenant_id
          LEFT JOIN app.lab_security_settings s ON s.tenant_id = m.tenant_id
          LEFT JOIN app.membership_roles r
            ON r.tenant_id = m.tenant_id AND r.membership_id = m.id AND r.revoked_at IS NULL
         WHERE m.user_id = app.current_user_id()
         GROUP BY m.id, t.status`,
  );
  if (!r) return null;
  return {
    membershipId: str(r['id']),
    status: str(r['status']) as MembershipStatus,
    labSignoutAt: atOrNull(r['lab_signout_at']),
    joinedAt: at(r['joined_at']),
    tenantStatus: str(r['tenant_status']),
    labIdleMinutes: Number(r['lab_idle_minutes']),
    labRequiresMfa: r['lab_requires_mfa'] === true,
    roles: list(r['roles']),
  };
}

/**
 * Notes on the caller's session that it opened this lab, for their device list
 * (A-01). The session takes on the lab's idle limit if that is shorter than what
 * it has. Returns the minutes that now apply (REQ-SET-08).
 */
export async function rememberOpened(tx: TenantDb, sessionId: string): Promise<number> {
  const [r] = await rows(tx, sql`SELECT identity.session_opened_lab(${sessionId}) AS minutes`);
  return Number(r?.['minutes']);
}

/** True when the calling user is the one active Lab Admin of the current lab (REQ-ACC-10). */
export async function isOnlyLabAdmin(tx: TenantDb): Promise<boolean> {
  const [r] = await rows(
    tx,
    sql`SELECT count(*) = 1 AND bool_and(m.user_id = app.current_user_id()) AS only_admin
          FROM app.memberships m
          JOIN app.membership_roles r ON r.tenant_id = m.tenant_id AND r.membership_id = m.id
         WHERE m.status = 'active' AND r.role = 'lab_admin' AND r.revoked_at IS NULL`,
  );
  return r?.['only_admin'] === true;
}

// The lab itself ---------------------------------------------------------------------------

function toLab(r: Row): Lab {
  return {
    id: str(r['id']),
    slug: str(r['slug']),
    name: str(r['name']),
    status: str(r['status']),
    licenceNumber: strOrNull(r['licence_number']),
    licenceReviewRequired: r['licence_review_required'] === true,
    phone: strOrNull(r['phone']),
    email: strOrNull(r['email']),
    address: strOrNull(r['address']),
    city: strOrNull(r['city']),
    poBox: strOrNull(r['po_box']),
    countryCode: str(r['country_code']),
    currency: str(r['currency']),
    timezone: str(r['timezone']),
    version: Number(r['version']),
  };
}

export async function getLab(tx: TenantDb): Promise<Lab | null> {
  const [r] = await rows(tx, sql`SELECT * FROM app.tenants`);
  return r ? toLab(r) : null;
}

/** Applies the changes if the version matches. Null means someone else changed it first. */
export async function updateLab(
  tx: TenantDb,
  changes: LabChanges,
  version: number,
): Promise<Lab | null> {
  const columns: Record<keyof LabChanges, string> = {
    name: 'name',
    licenceNumber: 'licence_number',
    phone: 'phone',
    email: 'email',
    address: 'address',
    city: 'city',
    poBox: 'po_box',
    countryCode: 'country_code',
    currency: 'currency',
    timezone: 'timezone',
  };
  const sets = (Object.keys(changes) as (keyof LabChanges)[])
    .filter((k) => changes[k] !== undefined)
    .map((k) => sql`${sql.identifier(columns[k])} = ${changes[k] ?? null}`);
  const [r] = await rows(
    tx,
    sql`UPDATE app.tenants
           SET ${sql.join([...sets, sql`version = version + 1`, sql`updated_at = now()`], sql`, `)}
         WHERE version = ${version}
     RETURNING *`,
  );
  return r ? toLab(r) : null;
}

// Members --------------------------------------------------------------------------------

const MEMBER_SELECT = sql`
  SELECT m.id, m.user_id, m.status, m.display_name, m.title, m.registration_number,
         m.joined_at, m.version, p.full_name, p.email, p.mfa_enabled,
         coalesce(array_agg(r.role::text ORDER BY r.role) FILTER (WHERE r.id IS NOT NULL), '{}') AS roles
    FROM app.memberships m
    JOIN identity.lab_member_profiles() p ON p.user_id = m.user_id
    LEFT JOIN app.membership_roles r
      ON r.tenant_id = m.tenant_id AND r.membership_id = m.id AND r.revoked_at IS NULL`;

function toMember(r: Row): Member {
  return {
    id: str(r['id']),
    userId: str(r['user_id']),
    fullName: str(r['full_name']),
    email: str(r['email']),
    mfaEnabled: r['mfa_enabled'] === true,
    status: str(r['status']) as MembershipStatus,
    roles: list(r['roles']),
    displayName: strOrNull(r['display_name']),
    title: strOrNull(r['title']),
    registrationNumber: strOrNull(r['registration_number']),
    joinedAt: at(r['joined_at']),
    version: Number(r['version']),
  };
}

/** Members of the current lab. Removed members are left out unless asked for. */
export async function listMembers(tx: TenantDb, includeRemoved = false): Promise<Member[]> {
  const where = includeRemoved ? sql`` : sql`WHERE m.status <> 'removed'`;
  const found = await rows(
    tx,
    sql`${MEMBER_SELECT} ${where} GROUP BY m.id, p.full_name, p.email, p.mfa_enabled
        ORDER BY p.full_name, m.id`,
  );
  return found.map(toMember);
}

export async function getMember(tx: TenantDb, membershipId: string): Promise<Member | null> {
  const [r] = await rows(
    tx,
    sql`${MEMBER_SELECT} WHERE m.id = ${membershipId}
        GROUP BY m.id, p.full_name, p.email, p.mfa_enabled`,
  );
  return r ? toMember(r) : null;
}

/** Only the fields a Lab Admin may change (SEC-B-01, REQ-ACC-08). */
export async function updateMember(
  tx: TenantDb,
  membershipId: string,
  changes: MemberChanges,
  version: number,
): Promise<boolean> {
  const columns: Record<keyof MemberChanges, string> = {
    displayName: 'display_name',
    title: 'title',
    registrationNumber: 'registration_number',
  };
  const sets = (Object.keys(changes) as (keyof MemberChanges)[])
    .filter((k) => changes[k] !== undefined)
    .map((k) => sql`${sql.identifier(columns[k])} = ${changes[k] ?? null}`);
  const r = await tx.execute(
    sql`UPDATE app.memberships
           SET ${sql.join([...sets, sql`version = version + 1`, sql`updated_at = now()`], sql`, `)}
         WHERE id = ${membershipId} AND version = ${version} AND status <> 'removed'`,
  );
  return (r.rowCount ?? 0) === 1;
}

/** Makes the member hold exactly these roles. Revokes the rest, keeps history. */
export async function setMemberRoles(
  tx: TenantDb,
  membershipId: string,
  roles: readonly string[],
): Promise<void> {
  const wanted = sql`ARRAY[${sql.join(
    roles.map((r) => sql`${r}`),
    sql`, `,
  )}]::app.role_key[]`;
  await tx.execute(
    sql`UPDATE app.membership_roles
           SET revoked_at = now(), revoked_by = app.current_user_id(), updated_at = now()
         WHERE membership_id = ${membershipId} AND revoked_at IS NULL
           AND NOT (role = ANY (${wanted}))`,
  );
  await tx.execute(
    sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role, granted_by)
        SELECT app.current_tenant_id(), ${membershipId}, w.role, app.current_user_id()
          FROM unnest(${wanted}) AS w(role)
         WHERE NOT EXISTS (
           SELECT 1 FROM app.membership_roles h
            WHERE h.membership_id = ${membershipId} AND h.role = w.role AND h.revoked_at IS NULL)`,
  );
}

/** suspend, reactivate or remove. False if the member wasn't in a state that allows it. */
export async function setMemberStatus(
  tx: TenantDb,
  membershipId: string,
  to: MembershipStatus,
): Promise<boolean> {
  const from: Record<MembershipStatus, readonly MembershipStatus[]> = {
    suspended: ['active'],
    active: ['suspended'],
    removed: ['active', 'suspended'],
  };
  const allowed = sql`ARRAY[${sql.join(
    from[to].map((s) => sql`${s}`),
    sql`, `,
  )}]::app.membership_status[]`;
  const r = await tx.execute(
    sql`UPDATE app.memberships
           SET status = ${to}::app.membership_status,
               suspended_at = CASE WHEN ${to} = 'suspended' THEN now() ELSE suspended_at END,
               removed_at = CASE WHEN ${to} = 'removed' THEN now() ELSE NULL END,
               version = version + 1, updated_at = now()
         WHERE id = ${membershipId} AND status = ANY (${allowed})`,
  );
  if ((r.rowCount ?? 0) !== 1) return false;
  if (to === 'removed') await revokeAllRoles(tx, membershipId);
  if (to !== 'active') await revokeInvitationsFrom(tx, membershipId);
  return true;
}

/**
 * Ends every role the member holds and keeps the history. A removed person
 * holds none, so coming back gives them only what the new invitation says
 * (REQ-ACC-09, ACC-11).
 */
async function revokeAllRoles(tx: TenantDb, membershipId: string): Promise<void> {
  await tx.execute(
    sql`UPDATE app.membership_roles
           SET revoked_at = now(), revoked_by = app.current_user_id(), updated_at = now()
         WHERE membership_id = ${membershipId} AND revoked_at IS NULL`,
  );
}

/** Ends access to this lab for the member's current sessions (SEC-B-12). */
export async function signOutOfLab(tx: TenantDb, membershipId: string): Promise<boolean> {
  const r = await tx.execute(
    sql`UPDATE app.memberships SET lab_signout_at = now(), updated_at = now()
         WHERE id = ${membershipId} AND status <> 'removed'`,
  );
  return (r.rowCount ?? 0) === 1;
}

// Invitations ------------------------------------------------------------------------------

function toInvitation(r: Row): Invitation {
  return {
    id: str(r['id']),
    email: str(r['email']),
    roles: list(r['roles']),
    status: str(r['status']) as InvitationStatus,
    invitedBy: str(r['invited_by']),
    expiresAt: at(r['expires_at']),
    createdAt: at(r['created_at']),
  };
}

export async function listInvitations(tx: TenantDb, limit = 100): Promise<Invitation[]> {
  const found = await rows(
    tx,
    sql`SELECT * FROM app.invitations ORDER BY created_at DESC, id LIMIT ${limit}`,
  );
  return found.map(toInvitation);
}

export async function getInvitation(tx: TenantDb, id: string): Promise<Invitation | null> {
  const [r] = await rows(tx, sql`SELECT * FROM app.invitations WHERE id = ${id}`);
  return r ? toInvitation(r) : null;
}

/** Invitations sent since the start of the current UTC day: all, and by the calling user. */
export async function invitesSentToday(
  tx: TenantDb,
): Promise<{ lab: number; mine: number; ever: number }> {
  const [r] = await rows(
    tx,
    sql`SELECT count(*) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS lab,
               count(*) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                                  AND invited_by = app.current_user_id()) AS mine,
               count(*) AS ever
          FROM app.invitations`,
  );
  return {
    lab: Number(r?.['lab'] ?? 0),
    mine: Number(r?.['mine'] ?? 0),
    ever: Number(r?.['ever'] ?? 0),
  };
}

export interface NewInvitation {
  readonly email: string;
  readonly roles: readonly string[];
  readonly tokenHash: string;
  readonly ttlSeconds: number;
  /** Shown on the invite page before sign in. No patient data. */
  readonly details: { labName: string; inviterName: string; roles: readonly string[] };
}

/** The lab's invitation row and its link token, in one transaction. */
export async function createInvitation(tx: TenantDb, n: NewInvitation): Promise<Invitation> {
  const roles = sql`ARRAY[${sql.join(
    n.roles.map((r) => sql`${r}`),
    sql`, `,
  )}]::app.role_key[]`;
  const [r] = await rows(
    tx,
    sql`INSERT INTO app.invitations (tenant_id, email, roles, token_hash, invited_by, expires_at)
        VALUES (app.current_tenant_id(), ${n.email}, ${roles}, ${n.tokenHash},
                app.current_user_id(), now() + make_interval(secs => ${n.ttlSeconds}))
     RETURNING *`,
  );
  if (!r) throw new Error('invitation insert returned nothing');
  await tx.execute(
    sql`SELECT identity.invitation_issue(${n.tokenHash}, ${n.email}, app.current_tenant_id(),
                                         ${JSON.stringify(n.details)}::jsonb,
                                         make_interval(secs => ${n.ttlSeconds}))`,
  );
  return toInvitation(r);
}

/** Revokes a pending invitation and kills its link. False if it wasn't pending. */
export async function revokeInvitation(tx: TenantDb, id: string): Promise<boolean> {
  const [r] = await rows(
    tx,
    sql`UPDATE app.invitations
           SET status = 'revoked', revoked_at = now(), revoked_by = app.current_user_id(),
               updated_at = now()
         WHERE id = ${id} AND status = 'pending'
     RETURNING token_hash`,
  );
  if (!r) return false;
  await tx.execute(sql`SELECT identity.invitation_void(${str(r['token_hash'])})`);
  return true;
}

/**
 * Ends the waiting invitations this member sent, and their links. For when they
 * lose the right to invite, so nobody comes back through an address they invited
 * earlier (SEC-C-58).
 */
export async function revokeInvitationsFrom(tx: TenantDb, membershipId: string): Promise<void> {
  const sent = await rows(
    tx,
    sql`SELECT i.id FROM app.invitations i JOIN app.memberships m ON m.user_id = i.invited_by
         WHERE m.id = ${membershipId} AND i.status = 'pending' ORDER BY i.id`,
  );
  for (const r of sent) await revokeInvitation(tx, str(r['id']));
}

/** The roles a person holds in this lab now. None unless their membership is active. */
export async function activeRolesOf(tx: TenantDb, userId: string): Promise<string[]> {
  const found = await rows(
    tx,
    sql`SELECT r.role::text AS role FROM app.memberships m
          JOIN app.membership_roles r ON r.tenant_id = m.tenant_id AND r.membership_id = m.id
         WHERE m.user_id = ${userId} AND m.status = 'active' AND r.revoked_at IS NULL`,
  );
  return found.map((r) => str(r['role']));
}

/** A pending, unexpired invitation by its token hash, for acceptance. */
export async function pendingInvitationByToken(
  tx: TenantDb,
  tokenHash: string,
): Promise<(Invitation & { expired: boolean }) | null> {
  const [r] = await rows(
    tx,
    sql`SELECT *, expires_at <= now() AS expired FROM app.invitations
         WHERE token_hash = ${tokenHash} AND status = 'pending'`,
  );
  return r ? { ...toInvitation(r), expired: r['expired'] === true } : null;
}

/**
 * Accepts an invitation for the calling user: creates the membership (or brings
 * back a removed one), adds the invited roles granted by the inviter, and marks
 * the invitation accepted. Returns the membership id.
 */
export async function acceptInvitation(tx: TenantDb, invitation: Invitation): Promise<string> {
  const [m] = await rows(
    tx,
    sql`INSERT INTO app.memberships (tenant_id, user_id)
        VALUES (app.current_tenant_id(), app.current_user_id())
        ON CONFLICT (tenant_id, user_id) DO UPDATE
          SET status = 'active', removed_at = NULL, suspended_at = NULL,
              joined_at = CASE WHEN app.memberships.status = 'removed' THEN now()
                               ELSE app.memberships.joined_at END,
              version = app.memberships.version + 1, updated_at = now()
          WHERE app.memberships.status = 'removed'
     RETURNING id`,
  );
  let membershipId = m ? str(m['id']) : null;
  // Someone removed before removal ended roles may still hold old ones.
  if (membershipId) await revokeAllRoles(tx, membershipId);
  if (!membershipId) {
    // Already a member (active or suspended): add the roles only.
    const [e] = await rows(
      tx,
      sql`SELECT id FROM app.memberships WHERE user_id = app.current_user_id()`,
    );
    if (!e) throw new Error('membership vanished during acceptance');
    membershipId = str(e['id']);
  }
  const roles = sql`ARRAY[${sql.join(
    invitation.roles.map((r) => sql`${r}`),
    sql`, `,
  )}]::app.role_key[]`;
  await tx.execute(
    sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role, granted_by)
        SELECT app.current_tenant_id(), ${membershipId}, w.role, ${invitation.invitedBy}::uuid
          FROM unnest(${roles}) AS w(role)
         WHERE NOT EXISTS (
           SELECT 1 FROM app.membership_roles h
            WHERE h.membership_id = ${membershipId} AND h.role = w.role AND h.revoked_at IS NULL)`,
  );
  await tx.execute(
    sql`UPDATE app.invitations
           SET status = 'accepted', accepted_at = now(), accepted_by = app.current_user_id(),
               updated_at = now()
         WHERE id = ${invitation.id} AND status = 'pending'`,
  );
  return membershipId;
}
