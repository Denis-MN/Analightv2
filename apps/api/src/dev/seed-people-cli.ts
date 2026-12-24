// `pnpm seed:people`: test people for the two synthetic labs, so the web app
// can be used on a laptop (P0-12). Synthetic only (D-45, D-73). Run
// `pnpm db:seed` first. Safe to run again.
//
// It refuses anything but a local database, with the same guard as the seed.
// The password is SEED_PASSWORD from .env.example. It works on a laptop only.
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { RoleKey } from '@labflow/contracts';
import {
  assertLocalMarker,
  assertSeedAllowed,
  createDatabase,
  markerFromConfig,
} from '@labflow/db';
import { goTrue } from '../identity/idp.js';

const LAB_A = '00000000-0000-4000-8000-00000000000a';
const LAB_B = '00000000-0000-4000-8000-00000000000b';

interface SeedPerson {
  readonly email: string;
  readonly fullName: string;
  readonly labs: Readonly<Record<string, readonly RoleKey[]>>;
}

const PEOPLE: readonly SeedPerson[] = [
  {
    email: 'admin@example.test',
    fullName: 'Test Admin',
    labs: { [LAB_A]: ['lab_admin'], [LAB_B]: ['receptionist'] },
  },
  {
    email: 'technician@example.test',
    fullName: 'Test Technician',
    labs: { [LAB_A]: ['lab_technician'] },
  },
  { email: 'nolab@example.test', fullName: 'Test Nolab', labs: {} },
];

const env = process.env;
const databaseUrl = env['DATABASE_URL'];
assertSeedAllowed({
  databaseUrl,
  labflowEnv: env['LABFLOW_ENV'],
  nodeEnv: env['NODE_ENV'],
  pgHost: env['PGHOST'],
  pgHostAddr: env['PGHOSTADDR'],
  pgOptions: env['PGOPTIONS'],
});
const need = (name: string): string => {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set. See .env.example`);
  return value;
};
const password = need('SEED_PASSWORD');
const goTrueUrl = need('GOTRUE_URL');
if (!['localhost', '127.0.0.1'].includes(new URL(goTrueUrl).hostname)) {
  throw new Error('Seed refused: GOTRUE_URL is not on this machine');
}
const idp = goTrue({ url: goTrueUrl, adminToken: need('GOTRUE_ADMIN_TOKEN') });
const database = createDatabase({
  connectionString: need('DATABASE_URL'),
  applicationName: 'labflow-seed-people',
  max: 1,
});

try {
  // The same second step as `pnpm db:seed`: the catalog must say this database is local.
  const marker = await database.withTenant(
    { tenantId: LAB_A, userId: randomUUID(), requestId: 'seed-marker' },
    (tx) =>
      tx.execute<{ config: string[] | null }>(
        sql`SELECT s.setconfig AS config
              FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase
             WHERE d.datname = current_database() AND s.setrole = 0`,
      ),
  );
  assertLocalMarker(markerFromConfig(marker.rows[0]?.config));

  for (const person of PEOPLE) {
    const requestId = `seed-${randomUUID()}`;
    const known = await database.withIdentity(requestId, (s) => s.loginLookup(person.email));
    // db:reset keeps the login service's users, so one may exist already.
    const userId =
      known?.userId ??
      (await idp.checkPassword(person.email, password)) ??
      (await idp.createUser(person.email, password));
    if (!known) {
      await database.withIdentity(requestId, async (s) => {
        await s.registerUser({
          id: userId,
          email: person.email,
          fullName: person.fullName,
          phone: null,
        });
        await s.markEmailVerified(userId);
      });
    }
    for (const [tenantId, roles] of Object.entries(person.labs)) {
      await database.withTenant({ tenantId, userId, requestId }, async (tx) => {
        const added = await tx.execute<{ id: string }>(
          sql`INSERT INTO app.memberships (tenant_id, user_id)
              VALUES (app.current_tenant_id(), app.current_user_id())
              ON CONFLICT (tenant_id, user_id) DO NOTHING RETURNING id`,
        );
        const membership = added.rows[0]?.id;
        if (!membership) return;
        for (const role of roles) {
          await tx.execute(
            sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role)
                VALUES (app.current_tenant_id(), ${membership}, ${role}::app.role_key)`,
          );
        }
      });
    }
  }
  process.stdout.write(`Seed done: ${PEOPLE.map((p) => p.email).join(', ')}\n`);
} finally {
  await database.close();
}
