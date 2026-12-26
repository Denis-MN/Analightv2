// The first two platform owners (P1-01d, REQ-ACC-20, D-65). One transaction, as
// labflow_owner, like the migrations. The running API and worker don't have that
// login, so importing this there does nothing.
import pg from 'pg';
import { MIGRATION_ROLE } from './migrate.js';
import { assertVerifiedTls } from './tls.js';

// Any fixed number works. It makes two runs at once take turns.
const LOCK_KEY = 7_202_612;

export class FirstOwnersError extends Error {
  override readonly name = 'FirstOwnersError';
}

export interface FirstOwner {
  readonly fullName: string;
  /** Lower case. */
  readonly email: string;
}

export interface FirstOwnersPlan {
  readonly people: readonly [FirstOwner, FirstOwner];
  readonly runBy: string;
  /** false: check everything, change nothing. */
  readonly confirm: boolean;
  /** Makes the account at the login service. Returns its id. */
  createAccount(person: FirstOwner): Promise<string>;
  /** Takes back an account made by this run, when a later step fails. */
  removeAccount(userId: string): Promise<void>;
  /** The sealed email for this person. */
  letter(person: FirstOwner): { id: string; sealed: string; ttlSeconds: number };
}

export async function setUpFirstOwners(
  connectionString: string,
  plan: FirstOwnersPlan,
): Promise<'checked' | 'done'> {
  assertVerifiedTls(connectionString);
  const client = new pg.Client({ connectionString, application_name: 'labflow-first-owners' });
  await client.connect();
  const made: string[] = [];
  let committing = false;
  try {
    const who = await client.query<{ user: string }>('SELECT current_user AS user');
    if (who.rows[0]?.user !== MIGRATION_ROLE) {
      throw new FirstOwnersError(`this command runs as ${MIGRATION_ROLE} only`);
    }
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
    const done = await client.query('SELECT 1 FROM platform.owner_setup');
    if (done.rows.length > 0) {
      throw new FirstOwnersError('the first platform owners were already set up');
    }
    const [first, second] = plan.people;
    if (first.email === second.email) {
      throw new FirstOwnersError('the two owners must be two people with their own addresses');
    }
    // Never an account someone made by signing up (REQ-ACC-20).
    const used = await client.query<{ used: boolean }>(
      `SELECT bool_or(identity.email_held(e) OR EXISTS (
                SELECT 1 FROM identity.users u WHERE u.email = e)) AS used
         FROM unnest($1::text[]) AS e`,
      [plan.people.map((p) => p.email)],
    );
    if (used.rows[0]?.used !== false) {
      throw new FirstOwnersError(
        'an address already belongs to an account. Use addresses that are new here',
      );
    }
    if (!plan.confirm) {
      await client.query('ROLLBACK');
      return 'checked';
    }
    for (const person of plan.people) {
      const id = await plan.createAccount(person);
      made.push(id);
      const added = await client.query<{ ok: boolean }>(
        'SELECT identity.register_user($1, $2, $3, NULL) AS ok',
        [id, person.email, person.fullName],
      );
      if (added.rows[0]?.ok !== true) throw new FirstOwnersError('an account could not be added');
      const letter = plan.letter(person);
      await client.query('SELECT identity.email_enqueue($1, $2, make_interval(secs => $3))', [
        letter.id,
        letter.sealed,
        letter.ttlSeconds,
      ]);
    }
    await client.query('SELECT platform.set_up_first_owners($1, $2, $3)', [...made, plan.runBy]);
    committing = true;
    await client.query('COMMIT');
    return 'done';
  } catch (error) {
    // After COMMIT was sent it may have worked, so the accounts must stay.
    if (committing) {
      throw new FirstOwnersError(
        'the connection ended while saving. Run it again to see if it worked',
      );
    }
    await client.query('ROLLBACK').catch(() => undefined);
    for (const id of made) {
      await plan.removeAccount(id).catch(() => {
        throw new FirstOwnersError(
          'nothing was saved, but an account is left at the login service. Remove it before the next run',
        );
      });
    }
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}
