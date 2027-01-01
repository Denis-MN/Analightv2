// The report job against Postgres and a real queue, with storage behind a fake fetch
// (P1-11b, ADR-011, REQ-REP-01 to 04, REQ-TEN-06). Synthetic people only (D-45, D-73).
import { createHash, randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  approvals,
  catalog,
  createCheckCodes,
  createDatabase,
  invoiceDocuments,
  reports,
  results,
  visits,
  type Database,
} from '@labflow/db';
import { createWorkerDatabase, type WorkerDatabase } from '@labflow/db/worker';
import type { S3Options } from '@labflow/storage';
import { createLogger } from '../../src/log.js';
import { renderInvoice } from '../../src/invoice.js';
import { giveUpPdf } from '../../src/pdf.js';
import { renderReport } from '../../src/report.js';
import { startWorker, type RunningWorker } from '../../src/worker.js';

const CHECK_KEY = 'not-a-real-key-only-for-report-tests';
const codes = createCheckCodes(CHECK_KEY, 'https://app.example.test');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

function testUrl(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
}

let api: Database;
let ownerDb: Database;
let labs: WorkerDatabase;
let running: RunningWorker | null = null;
let stored: Map<string, Buffer>;
let calls: string[];
let down: boolean;
/** What the bucket says it stored it as. */
let version: string | null;
let lines: string[];

type Row = Record<string, unknown>;
async function asOwner(lab: string, query: SQL, userId: string = randomUUID()): Promise<Row[]> {
  const ctx = { tenantId: lab, userId, requestId: 'test-setup' };
  return ((await ownerDb.withTenant(ctx, (tx) => tx.execute(query))) as { rows: Row[] }).rows;
}

const storage: S3Options = {
  endpoint: 'https://files.example.test',
  region: 'ke-test-1',
  bucket: 'synthetic-files',
  accessKey: 'synthetic',
  secretKey: 'synthetic-secret-for-tests',
  fetch: (input, init) => {
    const key = new URL(input).pathname.replace('/synthetic-files/', '');
    calls.push(`${init?.method ?? 'GET'} ${key.split('/')[2] ?? ''}`);
    if (down) return Promise.resolve(new Response(null, { status: 503 }));
    if (init?.method === 'PUT') {
      stored.set(key, Buffer.from(init.body as Uint8Array));
      return Promise.resolve(new Response(null, { status: 200, headers: version === null ? {} : { 'x-amz-version-id': version } })); // prettier-ignore
    }
    const found = stored.get(key);
    return Promise.resolve(new Response(found ? new Uint8Array(found) : null, { status: found ? 200 : 404 })); // prettier-ignore
  },
};

/** A lab with one approved result and its issued report. */
async function issued() {
  const lab = randomUUID();
  await asOwner(
    lab,
    sql`INSERT INTO app.tenants (id, slug, name, status, phone)
        VALUES (${lab}, ${`lab-${lab.slice(0, 8)}`}, 'Synthetic Lab', 'active', '+254700000000')`,
  );
  const join = async (role: string, name: string) => {
    const id = randomUUID();
    await asOwner(
      lab,
      sql`INSERT INTO identity.users (id, email, full_name, email_verified_at)
          VALUES (${id}, ${`person-${id.slice(0, 8)}@example.test`}, ${name}, now())`,
    );
    await asOwner(
      lab,
      sql`INSERT INTO app.memberships (tenant_id, user_id) VALUES (${lab}, ${id})`,
    );
    await asOwner(
      lab,
      sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role)
          SELECT ${lab}, m.id, ${role}::app.role_key FROM app.memberships m WHERE m.user_id = ${id}`,
    );
    return id;
  };
  const technician = await join('lab_technician', 'Test User 1');
  const doctor = await join('pathologist', 'Test User 2');
  const signatureKey = `tenants/${lab}/signature/2026/12/${randomUUID()}.png`;
  stored.set(signatureKey, PNG);
  await asOwner(
    lab,
    sql`INSERT INTO app.files (tenant_id, kind, storage_key, mime_type, size_bytes, sha256, uploaded_by)
        VALUES (${lab}, 'signature', ${signatureKey}, 'image/png', ${PNG.length}, ${sha(PNG)}, ${doctor})`,
    doctor,
  );
  await asOwner(
    lab,
    sql`UPDATE app.memberships SET title = 'Synthetic title', registration_number = 'TST-0001',
               signature_file_id = (SELECT f.id FROM app.files f WHERE f.uploaded_by = ${doctor})
         WHERE user_id = ${doctor}`,
    doctor,
  );
  await asOwner(
    lab,
    sql`WITH notice AS (
          INSERT INTO app.privacy_notices (tenant_id, number, who_we_are, what_we_collect, who_sees,
            provider_line, how_long, your_rights, updated_by, published_at, published_by)
          VALUES (${lab}, 1, 'x', 'x', 'x', 'Synthetic line about results', 'x', 'x', ${doctor}, now(), ${doctor})
          RETURNING id)
        INSERT INTO app.patients (tenant_id, patient_number, full_name, birth_date, birth_estimated,
            sex, phone, residence, privacy_notice_id, registered_by)
          SELECT ${lab}, 'TST-0001', 'Test Patient 1', '1990-01-01', false, 'other', '+254700000000',
                 'Test Town', id, ${doctor} FROM notice`,
  );
  await asOwner(
    lab,
    sql`WITH c AS (INSERT INTO app.test_categories (tenant_id, name, sort_order)
                   VALUES (${lab}, 'Synthetic', 1) RETURNING id),
             i AS (INSERT INTO app.catalog_items (tenant_id, code, name, kind, unit, category_id, created_by)
                   SELECT ${lab}, 'TST-1', 'Synthetic TST-1', 'number', 'g/L', c.id, ${doctor} FROM c
                   RETURNING id)
        INSERT INTO app.catalog_prices (tenant_id, catalog_item_id, number, amount, set_by)
          SELECT ${lab}, i.id, 1, 100, ${doctor} FROM i`,
  );
  const as = (userId: string) => ({ tenantId: lab, userId, requestId: 'test-report' });
  const [visitId, testId] = await api.withTenant(as(technician), async (tx) => {
    const [patient] = (await tx.execute(sql`SELECT id FROM app.patients`)).rows as Row[];
    const [item] = (await tx.execute(sql`SELECT id FROM app.catalog_items`)).rows as Row[];
    const itemId = String(item?.['id']);
    const found = (await catalog.orderable(tx, [itemId])).get(itemId);
    if (!found) throw new Error('no such test');
    const visit = await visits.createVisit(tx, {
      patientId: String(patient?.['id']),
      bookingId: null,
      date: '2026-01-02',
      time: '08:15',
      requester: null,
      billTo: null,
      orders: [
        { itemId, code: found.code, name: found.name, isPackage: false, price: '100.00', tests: found.tests.map((test) => ({ test, specimen: 'Serum' })) }, // prettier-ignore
      ],
      cashDueDays: 0,
    });
    const [test] = (await tx.execute(sql`SELECT id FROM app.order_tests`)).rows as Row[];
    const id = String(test?.['id']);
    const saved = await results.saveResult(tx, id, 0, { kind: 'number', value: '5', flag: null, range: null, note: null }); // prettier-ignore
    expect(saved).toBe(1);
    return [visit, id] as const;
  });
  await api.withTenant(as(doctor), async (tx) => {
    const may = { check: false, approve: true };
    expect(await approvals.approve(tx, visitId, 'approve', [{ id: testId, version: 1 }], may)).toBeNull(); // prettier-ignore
    expect(await reports.issueReport(tx, visitId, codes)).toBe(true);
  });
  const [asked] = await asOwner(lab, sql`SELECT id, ref_id FROM app.outbox`);
  const job = {
    topic: 'report.render' as const,
    tenantId: lab,
    outboxId: String(asked?.['id']),
  };
  const files = () =>
    asOwner(
      lab,
      sql`SELECT f.storage_key, f.sha256, f.size_bytes::int AS size, f.uploaded_by, v.id,
                 f.storage_version
            FROM app.report_versions v JOIN app.files f ON f.id = v.file_id`,
    );
  const outcome = async () =>
    (await asOwner(lab, sql`SELECT outcome FROM app.outbox WHERE id = ${job.outboxId}`))[0]?.['outcome']; // prettier-ignore
  return { lab, doctor, signatureKey, job, files, outcome };
}
const deps = () => ({ labs, storage, codes });

beforeAll(() => {
  api = createDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 2 });
  ownerDb = createDatabase({ connectionString: testUrl('DATABASE_TEST_OWNER_URL'), max: 2 });
  labs = createWorkerDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 2 });
});
beforeEach(async () => {
  await asOwner(randomUUID(), sql`DELETE FROM jobs.pending`);
  await asOwner(randomUUID(), sql`DELETE FROM pgboss.job`);
  stored = new Map();
  calls = [];
  down = false;
  version = 'version-1';
  lines = [];
});
afterEach(async () => {
  await running?.stop();
  running = null;
});
afterAll(async () => {
  await labs.close();
  await api.close();
  await ownerDb.close();
});

describe('a report PDF', () => {
  it('is made from the queue, stored as recorded, and added to its version', async () => {
    const t = await issued();
    running = await startWorker({
      databaseUrl: testUrl('DATABASE_TEST_URL'),
      jobsDatabaseUrl: testUrl('JOBS_DATABASE_TEST_URL'),
      outboxSecret: 'worker-test-auth-secret-not-for-real',
      anchorStorage: null,
      sweepStorage: null,
      eraseStorage: null,
      reports: { storage, checkKey: CHECK_KEY, webUrl: 'https://app.example.test' },
      sender: { send: () => Promise.reject(new Error('no emails here')) },
      log: createLogger((line) => lines.push(line)),
      pollSeconds: 0.5,
    });
    await expect.poll(async () => (await t.files()).length, { timeout: 15_000 }).toBe(1);
    const [file] = await t.files();
    const pdf = stored.get(String(file?.['storage_key']));
    expect(pdf?.subarray(0, 5).toString()).toBe('%PDF-');
    expect(file).toMatchObject({ sha256: sha(pdf ?? Buffer.alloc(0)), size: pdf?.length, uploaded_by: null, storage_version: 'version-1' }); // prettier-ignore
    // It reads what it draws, and writes one report.
    expect(calls).toEqual(['GET signature', 'PUT report_pdf']);
    expect(await t.outcome()).toBe('done');
    // Not in the title of the file, and not in a log.
    expect(pdf?.toString('latin1')).not.toContain('Test Patient');
    expect(lines.join('')).not.toMatch(/Test Patient|Test User|TST-/);
  });

  it('is made once, however often the job runs', async () => {
    const t = await issued();
    expect(await renderReport(deps(), t.job, randomUUID())).toBe('done');
    const [first] = await t.files();
    expect(await renderReport(deps(), t.job, randomUUID())).toBeNull();
    // Asked for twice before the first was ready.
    const again = randomUUID();
    await asOwner(
      t.lab,
      sql`INSERT INTO app.outbox (id, tenant_id, topic, ref_id, expires_at)
          SELECT ${again}, ${t.lab}, 'report.render', v.id, now() + interval '1 hour'
            FROM app.report_versions v`,
    );
    expect(await renderReport(deps(), { ...t.job, outboxId: again }, randomUUID())).toBe('done');
    expect(await t.files()).toEqual([first]);
    expect(calls.filter((c) => c.startsWith('PUT'))).toHaveLength(1);
  });

  it('is refused by a bucket that keeps no versions, where it could be swapped (SEC-C-81)', async () => {
    const t = await issued();
    for (const none of [null, 'null']) {
      version = none;
      await expect(renderReport(deps(), t.job, randomUUID())).rejects.toThrow('keeps no versions');
    }
    expect(await t.files()).toEqual([]);
    version = 'version-2';
    expect(await renderReport(deps(), t.job, randomUUID())).toBe('done');
    expect(await t.files()).toMatchObject([{ storage_version: 'version-2' }]);
  });

  it('is never made without the signature it should have', async () => {
    const t = await issued();
    stored.set(t.signatureKey, Buffer.concat([PNG, Buffer.from('x')]));
    await expect(renderReport(deps(), t.job, randomUUID())).rejects.toThrow('not as recorded');
    stored.delete(t.signatureKey);
    await expect(renderReport(deps(), t.job, randomUUID())).rejects.toThrow('no such file');
    expect(await t.files()).toEqual([]);
    expect(calls).not.toContain('PUT report_pdf');
  });

  it('waits for storage to come back, and can be asked for again after that', async () => {
    const t = await issued();
    down = true;
    await expect(renderReport(deps(), t.job, randomUUID())).rejects.toThrow('503');
    expect(await t.outcome()).toBeNull();
    await giveUpPdf(labs, t.job, randomUUID());
    expect(await t.outcome()).toBe('gave_up');
    expect(await t.files()).toEqual([]);
  });

  it("is never another lab's", async () => {
    const [one, other] = [await issued(), await issued()];
    await expect(
      renderReport(deps(), { ...one.job, tenantId: other.lab }, randomUUID()),
    ).rejects.toMatchObject({ code: 'OUTBOX_NOT_FOUND' });
    expect(calls).toEqual([]);
  });
});

describe('an invoice PDF (P1-12d, REQ-FIN-08)', () => {
  async function asked() {
    const t = await issued();
    await api.withTenant({ tenantId: t.lab, userId: t.doctor, requestId: 'test' }, async (tx) => {
      const [n] = (await tx.execute(sql`SELECT id FROM app.invoices`)).rows as Row[];
      expect(await invoiceDocuments.invoiceFile(tx, 'patient', String(n?.['id']))).toBe(
        'preparing',
      );
    });
    const [row] = await asOwner(t.lab, sql`SELECT id FROM app.outbox WHERE topic = 'invoice.render'`); // prettier-ignore
    const job = { topic: 'invoice.render' as const, tenantId: t.lab, outboxId: String(row?.['id']) }; // prettier-ignore
    const files = () =>
      asOwner(
        t.lab,
        sql`SELECT f.storage_key, f.kind, f.sha256, f.uploaded_by
              FROM app.invoice_documents d JOIN app.files f ON f.id = d.file_id`,
      );
    return { ...t, job, files };
  }

  it('is made from the queue and added to its document, once', async () => {
    const t = await asked();
    running = await startWorker({
      databaseUrl: testUrl('DATABASE_TEST_URL'),
      jobsDatabaseUrl: testUrl('JOBS_DATABASE_TEST_URL'),
      outboxSecret: 'worker-test-auth-secret-not-for-real',
      anchorStorage: null,
      sweepStorage: null,
      eraseStorage: null,
      reports: { storage, checkKey: CHECK_KEY, webUrl: 'https://app.example.test' },
      sender: { send: () => Promise.reject(new Error('no emails here')) },
      log: createLogger((line) => lines.push(line)),
      pollSeconds: 0.5,
    });
    await expect.poll(async () => (await t.files()).length, { timeout: 15_000 }).toBe(1);
    const [file] = await t.files();
    const pdf = stored.get(String(file?.['storage_key']));
    expect(file).toMatchObject({ kind: 'invoice_pdf', sha256: sha(pdf ?? Buffer.alloc(0)), uploaded_by: null }); // prettier-ignore
    expect(String(file?.['storage_key'])).toContain(`tenants/${t.lab}/invoice_pdf/`);
    expect(pdf?.toString('latin1')).not.toContain('Test Patient');
    expect(lines.join('')).not.toMatch(/Test Patient|Test User|TST-/);
    // No signature is read for it.
    expect(await renderInvoice(deps(), t.job, randomUUID())).toBeNull();
    expect(await t.files()).toHaveLength(1);
  });

  it('of a provider invoice is made the same way (P1-13d, REQ-PRV-05)', async () => {
    const t = await asked();
    // The visit, now on a provider's invoice. Put there as the owner with nobody at work.
    const provider = randomUUID();
    const prv = randomUUID();
    for (const step of [
      sql`INSERT INTO app.providers (id, tenant_id, name, kind, terms_days, created_by)
          VALUES (${provider}, ${t.lab}, 'Test Provider 1', 'clinic', 30, ${t.doctor})`,
      sql`INSERT INTO app.visit_payer_changes (tenant_id, visit_id, number, payment_mode, bill_to_provider_id, reason, made_by)
          SELECT ${t.lab}, v.id, 1, 'credit', ${provider}, 'Synthetic reason', ${t.doctor} FROM app.visits v`,
      // Both at once: one without visits is refused.
      sql`WITH p AS (
            INSERT INTO app.provider_invoices (id, tenant_id, invoice_number, provider_id, issue_date, due_date, total, created_by)
            VALUES (${prv}, ${t.lab}, 'PRV-2030-0001', ${provider}, '2030-01-02', '2030-02-01', 100, ${t.doctor}) RETURNING id)
          INSERT INTO app.provider_invoice_items (tenant_id, provider_invoice_id, invoice_id, amount)
          SELECT ${t.lab}, p.id, n.id, 100 FROM p, app.invoices n`,
    ]) {
      await asOwner(t.lab, step);
    }
    await api.withTenant({ tenantId: t.lab, userId: t.doctor, requestId: 'test' }, async (tx) => {
      expect(await invoiceDocuments.invoiceFile(tx, 'provider', prv)).toBe('preparing');
    });
    const [row] = await asOwner(
      t.lab,
      sql`SELECT o.id FROM app.outbox o JOIN app.invoice_documents d ON d.id = o.ref_id
           WHERE d.provider_invoice_id IS NOT NULL`,
    );
    expect(await renderInvoice(deps(), { ...t.job, outboxId: String(row?.['id']) }, randomUUID())).toBe('done'); // prettier-ignore
    const [file] = await t.files();
    expect(file).toMatchObject({ kind: 'invoice_pdf', uploaded_by: null });
    const pdf = stored.get(String(file?.['storage_key']))?.toString('latin1') ?? '';
    expect(pdf).toContain('%PDF');
    expect(pdf).not.toMatch(/Test Patient|Test Provider/);
  });

  it("is never another lab's, and waits for storage to come back", async () => {
    const [one, other] = [await asked(), await asked()];
    await expect(
      renderInvoice(deps(), { ...one.job, tenantId: other.lab }, randomUUID()),
    ).rejects.toThrow('OUTBOX_NOT_FOUND');
    down = true;
    await expect(renderInvoice(deps(), one.job, randomUUID())).rejects.toThrow('503');
    expect(await one.files()).toEqual([]);
    down = false;
    expect(await renderInvoice(deps(), one.job, randomUUID())).toBe('done');
    expect(calls.filter((c) => c === 'GET signature')).toEqual([]);
  });
});
