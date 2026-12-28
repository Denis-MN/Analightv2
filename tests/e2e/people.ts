// Two synthetic labs and three synthetic people for one run (P0-13, D-45, D-73).
//
// The production build has no way to make a lab yet (sign up is Phase 3) and no
// seed (SEC-C-44), so this does it from outside: labs as the owner, people with
// the API container's own logins and packages. Names are new every run, so a run
// never depends on what an earlier one left.
import { randomBytes, randomUUID } from 'node:crypto';
import { script, sql } from '../prod/stack.js';

export interface Person {
  readonly email: string;
  readonly fullName: string;
  readonly password: string;
}
export interface Lab {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}
export interface World {
  readonly run: string;
  readonly labA: Lab;
  readonly labB: Lab;
  /** Lab Admin of A, Receptionist of B. */
  readonly admin: Person;
  /** Lab Technician of A only. */
  readonly technician: Person;
  /** Lab Technician of B only. */
  readonly outsider: Person;
}

export function makeWorld(): World {
  const run = randomBytes(4).toString('hex');
  const lab = (letter: string): Lab => ({
    id: randomUUID(),
    slug: `e2e-${letter.toLowerCase()}-${run}`,
    name: `Test Lab ${letter} ${run}`,
  });
  const person = (name: string): Person => ({
    email: `${name.toLowerCase()}-${run}@example.test`,
    fullName: `Test ${name}`,
    password: randomBytes(16).toString('hex'),
  });
  const world: World = {
    run,
    labA: lab('A'),
    labB: lab('B'),
    admin: person('Admin'),
    technician: person('Technician'),
    outsider: person('Outsider'),
  };

  for (const l of [world.labA, world.labB]) {
    // FORCE RLS applies to the owner too.
    sql(
      'labflow_owner',
      `BEGIN; SET LOCAL app.tenant_id = '${l.id}';
       INSERT INTO app.tenants (id, slug, name, status)
       VALUES ('${l.id}', '${l.slug}', '${l.name}', 'active'); COMMIT;`,
    );
  }
  const people = [
    { ...world.admin, labs: [[world.labA.id, 'lab_admin'], [world.labB.id, 'receptionist']] }, // prettier-ignore
    { ...world.technician, labs: [[world.labA.id, 'lab_technician']] },
    { ...world.outsider, labs: [[world.labB.id, 'lab_technician']] },
  ];
  script(
    'api',
    `import { sql } from 'drizzle-orm';
     import { createDatabase } from '@labflow/db';
     import { goTrue } from '/app/apps/api/dist/identity/idp.js';
     const env = process.env;
     const idp = goTrue({ url: env.GOTRUE_URL, adminToken: env.GOTRUE_ADMIN_TOKEN });
     const db = createDatabase({ connectionString: env.DATABASE_URL, max: 1 });
     for (const p of ${JSON.stringify(people)}) {
       const userId = await idp.createUser(p.email, p.password);
       await db.withIdentity('e2e-setup', async (s) => {
         await s.registerUser({ id: userId, email: p.email, fullName: p.fullName, phone: null });
         await s.markEmailVerified(userId);
       });
       for (const [tenantId, role] of p.labs) {
         await db.withTenant({ tenantId, userId, requestId: 'e2e-setup' }, async (tx) => {
           const added = await tx.execute(sql\`INSERT INTO app.memberships (tenant_id, user_id)
             VALUES (app.current_tenant_id(), app.current_user_id()) RETURNING id\`);
           await tx.execute(sql\`INSERT INTO app.membership_roles (tenant_id, membership_id, role)
             VALUES (app.current_tenant_id(), \${added.rows[0].id}, \${role}::app.role_key)\`);
         });
       }
     }
     await db.close();
     console.log('true');`,
  );
  return world;
}

/** The Lab Admin of A is a Doctor there too from now on, still without a signature. */
export function makeDoctor({ labA, admin }: World): void {
  sql(
    'labflow_owner',
    `BEGIN; SET LOCAL app.tenant_id = '${labA.id}';
     INSERT INTO app.membership_roles (tenant_id, membership_id, role)
     SELECT m.tenant_id, m.id, 'pathologist' FROM app.memberships m
      WHERE m.user_id = (SELECT id FROM identity.users WHERE email = '${admin.email}');
     UPDATE app.memberships SET title = 'Synthetic title', registration_number = 'TST-0001'
      WHERE user_id = (SELECT id FROM identity.users WHERE email = '${admin.email}'); COMMIT;`,
  );
}
