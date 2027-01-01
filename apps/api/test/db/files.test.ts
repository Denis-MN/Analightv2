// File records and download links against Postgres (P0-09, REQ-TEN-05,
// SEC-C-32). Storage is in memory here; test/storage covers the real thing.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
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
  testPictures,
} from '../helpers.js';
import { PictureServiceError } from '../../src/pictures/client.js';

function testUrl(key: 'DATABASE_TEST_OWNER_URL' | 'DATABASE_TEST_URL'): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
}

let db: Database;
let ownerDb: Database;
let app: FastifyInstance;
let identity: ReturnType<typeof testIdentity>;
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

let picturesDown = false;

beforeAll(async () => {
  db = createDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 4 });
  ownerDb = createDatabase({ connectionString: testUrl('DATABASE_TEST_OWNER_URL'), max: 2 });
  identity = testIdentity(db);
  app = buildApp({
    database: db,
    identity,
    storage,
    pictures: {
      ...testPictures,
      cleanSignature: (bytes) =>
        picturesDown
          ? Promise.reject(new PictureServiceError('synthetic'))
          : testPictures.cleanSignature(bytes),
    },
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
    // The version that was stored, and no later one (SEC-C-81).
    expect(file.storageVersion).not.toBeNull();
    expect(new URL(url).searchParams.get('versionId')).toBe(file.storageVersion);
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

  it('a PDF always has its version, and it never changes (SEC-C-81)', async () => {
    const lab = await newLab();
    const pdf = (kind: string, version: string | null) =>
      run(
        ownerDb,
        lab,
        sql`INSERT INTO app.files (tenant_id, kind, storage_key, mime_type, size_bytes, sha256,
                                   storage_version)
            VALUES (${lab}, ${kind}::app.file_kind,
                    ${`tenants/${lab}/${kind}/2030/01/${randomUUID()}.pdf`}, 'application/pdf', 1,
                    ${'0'.repeat(64)}, ${version})`,
      );
    for (const kind of ['report_pdf', 'invoice_pdf']) {
      await expect(pdf(kind, null)).rejects.toMatchObject({ cause: { constraint: 'files_pdf_version' } }); // prettier-ignore
      await expect(pdf(kind, 'null')).rejects.toMatchObject({ cause: { constraint: 'files_storage_version_real' } }); // prettier-ignore
      await expect(pdf(kind, 'a&b=c')).rejects.toMatchObject({ cause: { constraint: 'files_storage_version_format' } }); // prettier-ignore
      await pdf(kind, 'v-1');
    }
    await expect(
      run(db, lab, sql`UPDATE app.files SET storage_version = 'v-2'`),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
  });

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

describe('own signature per lab (P1-01b, REQ-ACC-19)', () => {
  /** Plain blocks of ink. Never a real signature (D-45). */
  const picture = async (width = 120): Promise<string> => {
    const ink = await sharp({
      create: { width, height: 40, channels: 3, background: '#101018' },
    })
      .png()
      .toBuffer();
    const page = await sharp({
      create: { width: 400, height: 200, channels: 3, background: '#ffffff' },
    })
      .composite([{ input: ink, left: 40, top: 40 }])
      .png()
      .toBuffer();
    return page.toString('base64');
  };
  const call = (
    method: 'GET' | 'PUT' | 'DELETE',
    lab: string,
    user?: string,
    payload?: object,
    freshCode = true,
  ) =>
    send(app, {
      method,
      url: `/api/v1/labs/${lab}/me/signature`,
      ...(user ? { user } : {}),
      ...(payload ? { payload } : {}),
      headers: freshCode ? { [MFA_AGE_HEADER]: '0' } : {},
    });
  interface Answer {
    name: string;
    signature: { image: string; uploadedAt: string } | null;
  }
  const mine = async (lab: string, user: string) =>
    (await call('GET', lab, user)).json<Answer>().signature;

  it('adds, shows, replaces and removes it, and keeps every old file', async () => {
    const lab = await newLab();
    const tech = await member(lab, 'lab_technician');
    expect((await call('GET', lab, tech)).json()).toEqual({
      name: 'Synthetic Person',
      title: null,
      registrationNumber: null,
      signature: null,
    });
    const first = await call('PUT', lab, tech, { image: await picture() });
    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toContain('no-store');
    const image = first.json<Answer>().signature?.image ?? '';
    expect(image).toMatch(/^data:image\/png;base64,/);
    expect((await mine(lab, tech))?.image).toBe(image);

    await call('PUT', lab, tech, { image: await picture(200) });
    expect((await mine(lab, tech))?.image).not.toBe(image);
    expect((await call('DELETE', lab, tech)).statusCode).toBe(204);
    expect(await mine(lab, tech)).toBeNull();

    const kept = await run(ownerDb, lab, sql`SELECT uploaded_by FROM app.files`);
    expect(kept).toEqual([{ uploaded_by: tech }, { uploaded_by: tech }]);
    const audited = await run(
      ownerDb,
      lab,
      sql`SELECT actor_user_id FROM audit.audit_events
           WHERE entity_type = 'memberships' AND action = 'update'`,
    );
    expect(audited).toEqual(Array.from({ length: 3 }, () => ({ actor_user_id: tech })));
    expect(logs.join('')).not.toContain('base64');
  });

  it('is one per lab, and nobody else can see it: not an admin, not by link', async () => {
    const [lab, labB] = [await newLab(), await newLab()];
    const tech = await member(lab, 'lab_technician');
    const admin = await member(lab, 'lab_admin');
    await run(
      ownerDb,
      labB,
      sql`INSERT INTO app.memberships (tenant_id, user_id) VALUES (${labB}, ${tech})`,
    );
    await run(
      ownerDb,
      labB,
      sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role)
          SELECT tenant_id, id, 'lab_technician' FROM app.memberships`,
    );
    await call('PUT', lab, tech, { image: await picture() });
    expect(await mine(labB, tech)).toBeNull();
    expect(await mine(lab, admin)).toBeNull();
    expect((await call('GET', lab)).statusCode).toBe(401);
    expect((await call('PUT', lab, randomUUID(), { image: 'AAAA' })).statusCode).toBe(404);
    const [file] = await run(ownerDb, lab, sql`SELECT id FROM app.files`);
    expect((await download(lab, String(file?.['id']), admin)).statusCode).toBe(404);
    expect((await download(lab, String(file?.['id']), tech)).statusCode).toBe(404);
  });

  it('refuses bad pictures and extra fields, and stores nothing', async () => {
    const lab = await newLab();
    const tech = await member(lab, 'lab_technician');
    const blank = await sharp({
      create: { width: 200, height: 100, channels: 3, background: '#ffffff' },
    })
      .png()
      .toBuffer();
    const cases: [object, string?][] = [
      [{ image: Buffer.from('%PDF-1.7 synthetic').toString('base64') }, 'not_an_image'],
      [{ image: blank.toString('base64') }, 'blank'],
      [{ image: 'not base64!' }],
      [{}],
      [{ image: await picture(), membershipId: randomUUID() }],
    ];
    for (const [body, why] of cases) {
      const r = await call('PUT', lab, tech, body);
      expect(r.statusCode).toBe(400);
      if (why) {
        expect(r.json()).toMatchObject({ errors: [{ pointer: '/body/image', code: why }] });
      }
    }
    expect((await call('PUT', lab, tech, { image: 'A'.repeat(1_600_000) })).statusCode).toBe(413);
    expect(await run(ownerDb, lab, sql`SELECT 1 FROM app.files`)).toEqual([]);
  });

  it('asks for a fresh code when two-step is on, and always sends an email (SEC-C-63)', async () => {
    const lab = await newLab();
    const tech = await member(lab, 'lab_technician');
    const to = `person-${tech.slice(0, 8)}@example.test`;
    const told = () =>
      identity.email.sent.flatMap((m) =>
        m.kind === 'signature_changed' && m.to === to ? [[m.labName, m.change]] : [],
      );
    // Two-step sign in is off: no code, but an email each time.
    expect((await call('DELETE', lab, tech, undefined, false)).statusCode).toBe(204);
    expect(told()).toEqual([]);
    const body = { image: await picture() };
    expect((await call('PUT', lab, tech, body, false)).statusCode).toBe(200);
    expect((await call('PUT', lab, tech, body, false)).statusCode).toBe(200);
    expect((await call('DELETE', lab, tech, undefined, false)).statusCode).toBe(204);
    const all = ['added', 'replaced', 'removed'].map((change) => ['Synthetic Lab', change]);
    expect(told()).toEqual(all);

    await run(
      ownerDb,
      lab,
      sql`INSERT INTO identity.mfa_factors (user_id, secret_enc, key_id, enabled_at)
          VALUES (${tech}, repeat('A', 60), 'test', now())`,
    );
    for (const method of ['PUT', 'DELETE'] as const) {
      const r = await call(method, lab, tech, method === 'PUT' ? body : undefined, false);
      expect(r.statusCode).toBe(401);
      expect(r.json()).toMatchObject({ code: 'MFA_REQUIRED' });
    }
    // Looking needs no code. A refused or failed change sends nothing.
    expect((await call('GET', lab, tech, undefined, false)).statusCode).toBe(200);
    expect((await call('PUT', lab, tech, { image: 'AAAA' })).statusCode).toBe(400);
    expect(told()).toEqual(all);
    expect((await call('PUT', lab, tech, body)).statusCode).toBe(200);
    expect(told()).toHaveLength(4);
  });

  it('changes nothing in a suspended lab', async () => {
    const lab = await newLab('suspended');
    const admin = await member(lab, 'lab_admin');
    expect((await call('GET', lab, admin)).statusCode).toBe(200);
    expect((await call('PUT', lab, admin, { image: await picture() })).statusCode).toBe(403);
    expect((await call('DELETE', lab, admin)).statusCode).toBe(403);
  });

  it('says try later when the picture service is down, and still shows the old one', async () => {
    const lab = await newLab();
    const tech = await member(lab, 'lab_technician');
    await call('PUT', lab, tech, { image: await picture() });
    const before = await mine(lab, tech);
    picturesDown = true;
    try {
      expect((await call('PUT', lab, tech, { image: await picture(200) })).statusCode).toBe(503);
      expect(await mine(lab, tech)).toEqual(before);
    } finally {
      picturesDown = false;
    }
  });

  it('says try later when storage is down, and changes nothing', async () => {
    const lab = await newLab();
    const tech = await member(lab, 'lab_technician');
    await call('PUT', lab, tech, { image: await picture() });
    const before = await mine(lab, tech);
    storage.down = true;
    try {
      expect((await call('GET', lab, tech)).statusCode).toBe(503);
      expect((await call('PUT', lab, tech, { image: await picture(200) })).statusCode).toBe(503);
    } finally {
      storage.down = false;
    }
    expect(await mine(lab, tech)).toEqual(before);
    expect(await run(ownerDb, lab, sql`SELECT id FROM app.files`)).toHaveLength(1);
  });

  it('stops at 20 a day', async () => {
    const lab = await newLab();
    const tech = await member(lab, 'lab_technician');
    await run(
      ownerDb,
      lab,
      sql`INSERT INTO app.files (tenant_id, kind, storage_key, mime_type, size_bytes, sha256, uploaded_by)
          SELECT ${lab}, 'signature', 'tenants/' || ${lab} || '/signature/2026/12/' || gen_random_uuid() || '.png',
                 'image/png', 10, repeat('0', 64), ${tech}::uuid FROM generate_series(1, 20)`,
    );
    const r = await call('PUT', lab, tech, { image: await picture() });
    expect(r.statusCode).toBe(429);
  });

  it('the database refuses it from anyone else, or with a file that is not theirs', async () => {
    const lab = await newLab();
    const tech = await member(lab, 'lab_technician');
    const admin = await member(lab, 'lab_admin');
    await call('PUT', lab, tech, { image: await picture() });
    await call('PUT', lab, admin, { image: await picture() });
    const as = (user: string, query: SQL) =>
      db.withTenant({ tenantId: lab, userId: user, requestId: 'test-sig' }, (t) =>
        t.execute(query),
      );
    const point = (fileOf: SQL) => sql`
      UPDATE app.memberships SET signature_file_id = (${fileOf})
       WHERE user_id = ${tech}`;
    const adminFile = sql`SELECT id FROM app.files WHERE uploaded_by = ${admin}`;
    await expect(as(admin, point(adminFile))).rejects.toMatchObject({ cause: { code: '42501' } });
    await expect(as(tech, point(adminFile))).rejects.toMatchObject({ cause: { code: '23514' } });
    await expect(
      as(
        admin,
        sql`UPDATE app.memberships SET signature_file_id = NULL
             WHERE user_id = ${tech}`,
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
    // The same rule for a new membership.
    const newcomer = randomUUID();
    await run(
      ownerDb,
      lab,
      sql`INSERT INTO identity.users (id, email, full_name)
          VALUES (${newcomer}, ${`person-${newcomer.slice(0, 8)}@example.test`}, 'Synthetic Person')`,
    );
    await expect(
      as(
        admin,
        sql`INSERT INTO app.memberships (tenant_id, user_id, signature_file_id)
            SELECT ${lab}, ${newcomer}, id FROM app.files WHERE uploaded_by = ${admin}`,
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
    expect(await mine(lab, tech)).not.toBeNull();
  });
});
