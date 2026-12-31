// An email to every active Lab Admin of the lab, the one who did it included
// (SEC-B-27, SEC-C-67, SEC-C-72). It goes out with the transaction or not at all.
import type { RoleKey } from '@labflow/contracts';
import { tenancy, type IdentityEmail, type TenantDb } from '@labflow/db';
import { AppError } from '../http/errors.js';
import type { LabContext } from '../http/routes.js';
import type { EmailQueue } from '../identity/email.js';

export async function tellAdmins(
  db: TenantDb,
  email: EmailQueue,
  me: LabContext,
  words: (o: {
    readonly to: string;
    readonly at: string;
    readonly labName: string;
    /** The name of the person who did it. */
    readonly by: string;
  }) => IdentityEmail,
  /** Who else gets it, each person once. */
  alsoRoles: readonly RoleKey[] = [],
  /** Or one member, whatever their roles. */
  alsoMember: string | null = null,
): Promise<void> {
  const lab = await tenancy.getLab(db);
  const members = await tenancy.listMembers(db);
  const by = members.find((m) => m.id === me.membershipId);
  if (!lab || !by) throw new AppError('LAB_NOT_FOUND');
  const at = new Date().toISOString();
  const told: readonly string[] = ['lab_admin', ...alsoRoles];
  for (const admin of members) {
    const hears = admin.id === alsoMember || admin.roles.some((r) => told.includes(r));
    if (admin.status !== 'active' || !hears) continue;
    await email.identityFromLab(
      db,
      words({ to: admin.email, at, labName: lab.name, by: by.fullName }),
    );
  }
}
