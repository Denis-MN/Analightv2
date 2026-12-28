// The erase job against Postgres, with storage behind a fake fetch (D-116, SEC-C-78,
// migration 0032). Made-up rows only.
import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createDatabase, type Database } from '@labflow/db';
import { createWorkerDatabase, pictureErased, type WorkerDatabase } from '@labflow/db/worker';
import type { S3Options } from '@labflow/storage';
import { runErase } from '../../src/erase.js';
import { createLogger } from '../../src/log.js';

function testUrl(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
}

let ownerDb: Database;
let db: Database;
let labs: WorkerDatabase;
let lines: string[];
/** Keys storage refuses to delete. */
let stuck: Set<string>;
let stored: Set<string>;
const person = randomUUID();

const as = async (which: Database, lab: string, query: SQL) =>
  (
    (await which.withTenant({ tenantId: lab, userId: person, requestId: 'test-erase' }, (tx) =>
      tx.execute(query),
    )) as { rows: Record<string, unknown>[] }
  ).rows;

const pictures: S3Options = {
  endpoint: 'https://files.example.test',
  region: 'ke-test-1',
  bucket: 'synthetic-files',
  accessKey: 'synthetic',
  secretKey: 'synthetic-secret-for-tests',
  fetch: (input, init) => {
    const url = new URL(input);
    const key = url.pathname.replace('/synthetic-files/', '');
    if (init?.method === 'DELETE') {
      if (stuck.has(key)) return Promise.resolve(new Response(null, { status: 503 }));
      stored.delete(key);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    const asked = url.searchParams.get('prefix') ?? '';
    const found = stored.has(asked)
      ? `<Version><Key>${asked}</Key><VersionId>v1</VersionId></Version>`
      : '';
    return Promise.resolve(
      new Response(
        `<ListVersionsResult><IsTruncated>false</IsTruncated>${found}</ListVersionsResult>`,
      ),
    );
  },
};

/** A lab with a visit that has two photos: one erased by a person, one still on it. */
async function labWithForms() {
  const lab = randomUUID();
  await as(
    ownerDb,
    lab,
    sql`INSERT INTO app.tenants (id, slug, name, status)
        VALUES (${lab}, ${`lab-${lab.slice(0, 8)}`}, 'Synthetic Lab', 'active')`,
  );
  await as(
    ownerDb,
    lab,
    sql`WITH notice AS (
          INSERT INTO app.privacy_notices (tenant_id, number, who_we_are, what_we_collect, who_sees,
            provider_line, how_long, your_rights, updated_by, published_at, published_by)
          VALUES (${lab}, 1, 'x', 'x', 'x', 'Synthetic line about results', 'x', 'x', ${person}, now(), ${person})
          RETURNING id)
        INSERT INTO app.patients (tenant_id, patient_number, full_name, birth_date, birth_estimated,
            sex, phone, residence, privacy_notice_id, registered_by)
          SELECT ${lab}, 'TST-0001', 'Test Patient', '1990-01-01', false, 'other', '+254700000000',
                 'Test Town', id, ${person} FROM notice`,
  );
  const keys = [1, 2].map(() => `tenants/${lab}/request_form/2030/01/${randomUUID()}.jpg`);
  await as(
    ownerDb,
    lab,
    sql`INSERT INTO app.visits (tenant_id, patient_id, visit_number, opened_by, collected_at, payment_mode)
        SELECT ${lab}, id, 'VIS-2030-0001', ${person}, now(), 'cash' FROM app.patients`,
  );
  for (const [i, key] of keys.entries()) {
    stored.add(key);
    await as(
      ownerDb,
      lab,
      sql`WITH file AS (
            INSERT INTO app.files (tenant_id, kind, storage_key, mime_type, size_bytes, sha256)
            VALUES (${lab}, 'request_form', ${key}, 'image/jpeg', 1, repeat('0', 64)) RETURNING id)
          INSERT INTO app.visit_request_forms (tenant_id, visit_id, file_id, added_by, ended_at)
            SELECT ${lab}, v.id, file.id, ${person}, ${i === 0 ? sql`now()` : sql`NULL`}
              FROM app.visits v, file`,
    );
  }
  const [form] = await as(
    ownerDb,
    lab,
    sql`SELECT id FROM app.visit_request_forms WHERE ended_at IS NOT NULL`,
  );
  const [bad = '', good = ''] = keys;
  return { lab, form: String(form?.['id']), bad, good };
}
const erase = (lab: string, form: string) =>
  as(
    db,
    lab,
    sql`UPDATE app.visit_request_forms
           SET erased_at = now(), erased_by = ${person}, erase_reason = 'Synthetic reason'
         WHERE id = ${form}`,
  );
const run = (...labIds: string[]) =>
  runErase(
    {
      labs,
      pictures,
      upkeep: { labIds: () => Promise.resolve(labIds) },
      log: createLogger((l) => lines.push(l)),
    },
    randomUUID(),
  );
const deletedAt = async (lab: string, form: string) =>
  (
    await as(
      ownerDb,
      lab,
      sql`SELECT picture_deleted_at AS at FROM app.visit_request_forms WHERE id = ${form}`,
    )
  )[0]?.['at'];

beforeAll(async () => {
  ownerDb = createDatabase({ connectionString: testUrl('DATABASE_TEST_OWNER_URL'), max: 2 });
  db = createDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 2 });
  labs = createWorkerDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 2 });
  await as(
    ownerDb,
    randomUUID(),
    sql`INSERT INTO identity.users (id, email, full_name, email_verified_at)
        VALUES (${person}, ${`person-${person.slice(0, 8)}@example.test`}, 'Test User 1', now())`,
  );
});
afterAll(async () => {
  await Promise.all([ownerDb.close(), db.close(), labs.close()]);
});
beforeEach(() => {
  lines = [];
  stuck = new Set();
  stored = new Set();
});

it('deletes what a person erased and nothing else, and says so once', async () => {
  const { lab, form, bad, good } = await labWithForms();
  // Only taken off: it is kept.
  await run(lab);
  expect(stored).toEqual(new Set([bad, good]));
  await erase(lab, form);
  expect(await run(lab)).toBe('done');
  expect(stored).toEqual(new Set([good]));
  expect(await deletedAt(lab, form)).not.toBeNull();
  const [last] = await as(
    ownerDb,
    lab,
    sql`SELECT actor_user_id FROM audit.audit_events
         WHERE entity_type = 'visit_request_forms' ORDER BY seq DESC LIMIT 1`,
  );
  expect(last).toEqual({ actor_user_id: null });
  // The log has ids and counts, never a key or a reason.
  expect(lines.filter((l) => l.includes('erase.removed'))).toHaveLength(1);
  expect(lines.join('')).not.toMatch(/request_form\/|Synthetic reason/);
  stored.add(bad);
  await run(lab);
  expect(stored.has(bad)).toBe(true);
});

it('keeps a picture it could not delete on the list, and does the other labs', async () => {
  const [a, b] = [await labWithForms(), await labWithForms()];
  await erase(a.lab, a.form);
  await erase(b.lab, b.form);
  stuck.add(a.bad);
  await expect(run(a.lab, b.lab)).rejects.toThrow('some pictures were not erased');
  expect(await deletedAt(a.lab, a.form)).toBeNull();
  expect(await deletedAt(b.lab, b.form)).not.toBeNull();
  stuck.clear();
  expect(await run(a.lab, b.lab)).toBe('done');
  expect(stored).toEqual(new Set([a.good, b.good]));
});

it('a job can not erase, or say a picture is gone that nobody erased', async () => {
  const { lab, form } = await labWithForms();
  const job = { tenantId: lab, jobId: randomUUID() };
  const refused = { cause: { constraint: 'visit_request_forms_step' } };
  const set = (what: SQL) =>
    labs.withLabJob(job, (tx) =>
      tx.execute(sql`UPDATE app.visit_request_forms SET ${what} WHERE id = ${form}`),
    );
  await expect(
    set(sql`erased_at = now(), erased_by = ${person}, erase_reason = 'Synthetic'`),
  ).rejects.toMatchObject(refused);
  await expect(labs.withLabJob(job, (tx) => pictureErased(tx, form))).rejects.toMatchObject(
    refused,
  );
  await erase(lab, form);
  await labs.withLabJob(job, (tx) => pictureErased(tx, form));
  await expect(set(sql`picture_deleted_at = NULL`)).rejects.toMatchObject(refused);
});
