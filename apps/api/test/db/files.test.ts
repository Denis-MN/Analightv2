// File records and download links against Postgres (P0-09, REQ-TEN-05,
// SEC-C-32). Storage is in memory here; test/storage covers the real thing.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql, type SQL } from 'drizzle-orm';
import type { FileKind, RoleKey } from '@labflow/contracts';
import { createDatabase, type Database } from '@labflow/db';
import { buildApp } from '../../src/app.js';
import { storeFile } from '../../src/files/files.js';
import {
  headerSessions,
  MemoryStorage,
  MFA_AGE_HEADER,
  send,
  testIdentity,
  WEB_ORIGIN,
} from '../helpers.js';

function testUrl(key: 'DATABASE_TEST_OWNER_URL' | 'DATABASE_TEST_URL'): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
}

let db: Database;
let ownerDb: Database;
let app: FastifyInstance;
const storage = new MemoryStorage();
const logs: string[] = [];
type Row = Record<string, unknown>;

async function run(database: Database, lab: string, query: SQL): Promise<Row[]> {
  const ctx = { tenantId: lab, userId: randomUUID(), requestId: 'test-setup' };
  const result = (await database.withTenant(ctx, (tx) => tx.execute(query))) as { rows: Row[] };
  return result.rows;
}

async function newLab(status = 'active'): Promise<string> {
  const id = randomUUID();
  await run(
    ownerDb,
    id,
    sql`INSERT INTO app.tenants (id, slug, name, status)
        VALUES (${id}, ${`lab-${id.slice(0, 8)}`}, 'Synthetic Lab', ${status}::app.tenant_status)`,
  );
  return id;
}

async function member(lab: string, role: RoleKey): Promise<string> {
  const id = randomUUID();
  await run(
    ownerDb,
    lab,
    sql`INSERT INTO identity.users (id, email, full_name, email_verified_at)
        VALUES (${id}, ${`person-${id.slice(0, 8)}@example.test`}, 'Synthetic Person', now())`,
  );
  await run(
    ownerDb,
    lab,
    sql`WITH m AS (INSERT INTO app.memberships (tenant_id, user_id) VALUES (${lab}, ${id}) RETURNING id)
        INSERT INTO app.membership_roles (tenant_id, membership_id, role)
        SELECT ${lab}, id, ${role}::app.role_key FROM m`,
  );
  return id;
}

const PDF = new TextEncoder().encode('%PDF-1.7 synthetic');
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);

const store = (lab: string, kind: FileKind, bytes = PDF) =>
  db.withTenant({ tenantId: lab, userId: randomUUID(), requestId: 'test-store' }, (tx) =>
    storeFile(tx, storage, { tenantId: lab, kind, bytes }),
  );

const download = (lab: string, file: string, user?: string, mfa = true) =>
  send(app, {
    method: 'GET',
    url: `/api/v1/labs/${lab}/files/${file}/download`,
    ...(user ? { user } : {}),
    headers: mfa ? { [MFA_AGE_HEADER]: '0' } : {},
  });

beforeAll(async () => {
  db = createDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 4 });
  ownerDb = createDatabase({ connectionString: testUrl('DATABASE_TEST_OWNER_URL'), max: 2 });
  app = buildApp({
    database: db,
    identity: testIdentity(db),
    storage,
    authenticator: headerSessions,
    webOrigins: [WEB_ORIGIN],
    logLevel: 'info',
    logStream: { write: (line) => logs.push(line) },
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await db.close();
  await ownerDb.close();
});

describe('download links (REQ-TEN-05)', () => {
  it('gives a permitted member a 60 second link, audited and never logged', async () => {
    const lab = await newLab();
    const tech = await member(lab, 'lab_technician');
    const file = await store(lab, 'report_pdf');
    const before = Date.now();
    const r = await download(lab, file.id, tech);
    expect(r.statusCode).toBe(200);
    const { url, expiresAt } = r.json<{ url: string; expiresAt: string }>();
    expect(url).toContain(file.storageKey);
    const life = new Date(expiresAt).getTime() - before;
    expect(life).toBeGreaterThan(58_000);
    expect(life).toBeLessThanOrEqual(61_000);
    expect(logs.join('')).not.toContain(file.storageKey);

    const events = await run(
      ownerDb,
      lab,
      sql`SELECT actor_user_id FROM audit.audit_events
           WHERE action = 'read.file_link' AND entity_id = ${file.id}`,
    );
    expect(events).toEqual([{ actor_user_id: tech }]);
  });

  it('answers 404 the same way for missing, forbidden and other-lab files', async () => {
    const lab = await newLab();
    const labB = await newLab();
    const finance = await member(lab, 'finance_officer');
    const techB = await member(labB, 'lab_technician');
    const report = await store(lab, 'report_pdf');
    const answers = [
      await download(lab, randomUUID(), finance),
      await download(lab, report.id, finance),
      await download(labB, report.id, techB),
      await download(lab, report.id, techB),
    ];
    expect(answers.map((r) => r.statusCode)).toEqual([404, 404, 404, 404]);
    const [missing, forbidden, otherLab] = answers.map((r) => r.json<{ code: string }>().code);
    expect([forbidden, otherLab]).toEqual([missing, missing]);
    expect((await download(lab, report.id)).statusCode).toBe(401);
    expect((await download(lab, 'not-an-id', finance)).statusCode).toBe(404);
  });

  it('follows the kind: invoices for Finance, logo for everyone, signatures for nobody', async () => {
    const lab = await newLab();
    const finance = await member(lab, 'finance_officer');
    const admin = await member(lab, 'lab_admin');
    const invoice = await store(lab, 'invoice_pdf');
    const logo = await store(lab, 'logo', PNG);
    const signature = await store(lab, 'signature', PNG);
    expect((await download(lab, invoice.id, finance)).statusCode).toBe(200);
    expect((await download(lab, logo.id, finance)).statusCode).toBe(200);
    expect((await download(lab, signature.id, admin)).statusCode).toBe(404);
  });

  it('needs MFA for an Auditor of an active lab (SEC-C-35)', async () => {
    const lab = await newLab();
    const pending = await newLab('pending_review');
    const auditor = await member(lab, 'auditor');
    const early = await member(pending, 'auditor');
    const report = await store(lab, 'report_pdf');
    const refused = await download(lab, report.id, auditor, false);
    expect(refused.json<{ code: string }>().code).toBe('MFA_ENROLMENT_REQUIRED');
    expect((await download(lab, report.id, auditor)).statusCode).toBe(200);
    const draft = await store(pending, 'report_pdf');
    expect((await download(pending, draft.id, early, false)).statusCode).toBe(200);
  });
});

describe('file records', () => {
  const insert = (lab: string, key: string) =>
    run(
      db,
      lab,
      sql`INSERT INTO app.files (tenant_id, kind, storage_key, mime_type, size_bytes, sha256)
          VALUES (${lab}, 'logo', ${key}, 'image/png', 1, ${'0'.repeat(64)})`,
    );

  it("can't point at another lab's object or a loose path", async () => {
    const lab = await newLab();
    const other = randomUUID();
    for (const key of [
      `tenants/${other}/logo/2026/12/${randomUUID()}.png`,
      `tenants/${lab}/report_pdf/2026/12/${randomUUID()}.png`,
      `tenants/${lab}/logo/../../${other}/x.png`,
      `${randomUUID()}.png`,
    ]) {
      await expect(insert(lab, key), key).rejects.toMatchObject({ cause: { code: '23514' } });
    }
    await expect(
      insert(lab, `tenants/${lab}/logo/2026/12/${randomUUID()}.png`),
    ).resolves.toBeDefined();
  });

  it('never change and are never deleted by the app', async () => {
    const lab = await newLab();
    const file = await store(lab, 'logo', PNG);
    for (const q of [
      sql`UPDATE app.files SET mime_type = 'text/html' WHERE id = ${file.id}`,
      sql`DELETE FROM app.files WHERE id = ${file.id}`,
    ]) {
      await expect(run(db, lab, q)).rejects.toMatchObject({ cause: { code: '42501' } });
    }
  });
});
