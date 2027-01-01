// The running production-like stack: headers, sign up closed, TLS, logins and
// storage keys (P0-13, NFR-07, REQ-ACC-21, SEC-C-02, C-14, C-43, security/14, 22).
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { SECURITY_HEADERS } from '../../apps/api/src/http/security.js';
import { WEB_SECURITY_HEADERS } from '../../apps/web/security-headers.js';
import { compose, inside, inspect, root, script, sql, WEB } from './stack.js';

describe('the web server', () => {
  const asset = async (): Promise<string> =>
    /\/assets\/[\w.-]+\.js/.exec(await (await fetch(WEB)).text())?.[0] ?? '';

  it('sends exactly WEB_SECURITY_HEADERS with every answer of its own (security/22)', async () => {
    const pages = ['/', '/login', '/l/any-lab/staff', '/invoice', await asset(), '/assets/missing.js', '/healthz', '/api/v1/ready']; // prettier-ignore
    for (const page of pages) {
      const { headers } = await fetch(WEB + page);
      for (const [name, value] of Object.entries(WEB_SECURITY_HEADERS)) {
        expect(headers.get(name), `${page} ${name}`).toBe(value);
      }
    }
  });

  it('asks for no HSTS preload (SEC-C-43)', async () => {
    for (const page of ['/', '/api/v1/health']) {
      const value = (await fetch(WEB + page)).headers.get('strict-transport-security');
      expect(value).toBe('max-age=63072000; includeSubDomains');
    }
  });

  it('serves the app for its own addresses, and 404 for a missing asset', async () => {
    const deep = await fetch(`${WEB}/l/any-lab/staff`);
    expect(deep.status).toBe(200);
    expect(await deep.text()).toContain('<div id="root">');
    expect(deep.headers.get('cache-control')).toBe('no-cache');
    expect((await fetch(`${WEB}/assets/missing.js`)).status).toBe(404);
    const js = await fetch(WEB + (await asset()));
    expect(js.headers.get('cache-control')).toContain('immutable');
    expect(js.headers.get('content-encoding')).toBe('gzip');
  });

  it('serves the name and the icons as what they are', async () => {
    for (const [file, type] of [
      ['laki-health-logo-horizontal-colour.svg', 'image/svg+xml'],
      ['laki-health-icon-192.png', 'image/png'],
      ['favicon.ico', 'image/x-icon'],
      ['manifest.json', 'application/json'],
    ] as const) {
      const r = await fetch(`${WEB}/brand/${file}`);
      expect([r.status, r.headers.get('content-type')], file).toEqual([200, type]);
    }
  });

  it("passes the API's answers on with the API's headers, each once", async () => {
    const r = await fetch(`${WEB}/api/v1/health`);
    expect(await r.json()).toEqual({ status: 'ok' });
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(r.headers.get(name), name).toBe(value);
    }
  });

  it.each(['/api/v1/ready', '/api/v1//ready', '/api/v1/%72eady', '/api/v1/x/../ready'])(
    'keeps the readiness check inside: %s',
    async (url) => {
      const r = await fetch(WEB + url);
      expect(r.status).toBe(404);
    },
  );

  it('tells the API the real address, whatever the caller claims (security/14)', async () => {
    // One caller, many made up addresses. The API still counts them as one.
    const left = async (address: string): Promise<number> => {
      const r = await fetch(`${WEB}/api/v1/health`, {
        headers: { 'x-forwarded-for': address, forwarded: `for=${address}` },
      });
      return Number(r.headers.get('x-ratelimit-remaining'));
    };
    const first = await left('203.0.113.1');
    const second = await left('203.0.113.2');
    expect(first).toBeGreaterThan(0);
    expect(second).toBeLessThan(first);
  });
});

describe('pictures (P1-01b)', () => {
  const put = (size: number, page = 'me/signature') =>
    fetch(`${WEB}/api/v1/labs/00000000-0000-4000-8000-000000000001/${page}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: WEB },
      body: JSON.stringify({ image: 'A'.repeat(size) }),
    });

  it('lets a 1 MB picture through to the API, and stops anything over 2 MB', async () => {
    // 403: it reached the API, which wants a session first. nginx would say 413.
    for (const page of ['me/signature', 'settings/branding']) {
      const fits = await put(1_398_000, page);
      expect(fits.status, page).toBe(403);
      expect(fits.headers.get('content-type')).toContain('problem+json');
      expect((await put(2_200_000, page)).status, page).toBe(413);
    }
    // Every other route stays at 1 MB.
    expect((await put(1_398_000, 'me/leave')).status).toBe(413);
  });

  it('cleans one from the API, in a service of its own that opens only PNG and JPEG', () => {
    const drawn = inside('pictures', [
      'node',
      '--input-type=module',
      '-e',
      `const { createRequire } = await import('node:module');
       await import('/app/apps/api/dist/pictures/clean.js');
       const sharp = createRequire('/app/apps/api/dist/main.js')('sharp');
       const svg = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>')).png().toBuffer().then(() => 'opened', () => 'refused');
       const ink = await sharp({ create: { width: 90, height: 30, channels: 3, background: '#111111' } }).png().toBuffer();
       const page = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#ffffff' } })
         .composite([{ input: ink, left: 50, top: 50 }]).jpeg().toBuffer();
       console.log(JSON.stringify({ svg, page: page.toString('base64') }));`,
    ]);
    const { svg, page } = JSON.parse(drawn.out) as { svg: string; page: string };
    expect(svg).toBe('refused');
    const cleaned = script(
      'api',
      `const { pictureService } = await import('/app/apps/api/dist/pictures/client.js');
       const out = await pictureService(process.env.PICTURES_URL).cleanSignature(Buffer.from('${page}', 'base64'));
       const logo = await pictureService(process.env.PICTURES_URL).cleanLogo(Buffer.from('${page}', 'base64'));
       const form = await pictureService(process.env.PICTURES_URL).cleanRequestForm(Buffer.from('${page}', 'base64'));
       console.log(JSON.stringify([out.toString('latin1', 1, 4), out.length > 60, logo.toString('latin1', 1, 4), form.toString('hex', 0, 3)]));`,
    );
    expect(cleaned).toEqual(['PNG', true, 'PNG', 'ffd8ff']);
  });

  it('keeps the image library, the secrets and the network apart (SEC-C-62)', () => {
    // What every process in the container has loaded and was started with.
    const look = (service: string) => {
      const r = inside(service, ['sh', '-c', 'cat /proc/[0-9]*/maps; echo; echo ENV; cat /proc/[0-9]*/environ | tr "\\\\0" "\\\\n"']); // prettier-ignore
      const [maps = '', env = ''] = r.out.split('\nENV\n');
      return { library: maps.includes('vips'), names: env.split('\n').map((l) => l.split('=')[0]) };
    };
    const api = look('api');
    expect(api.library).toBe(false);
    expect(api.names).toContain('DATABASE_URL');
    const pictures = look('pictures');
    expect(pictures.library).toBe(true);
    expect(pictures.names).toContain('PICTURES_PORT');
    expect(
      pictures.names.filter((n) => /URL|SECRET|KEY|TOKEN|PASSWORD|SMTP|S3/.test(n ?? '')),
    ).toEqual([]);

    // By address, one at a time: a name that isn't found would prove little.
    const at = (service: string, port: number) => {
      const joined = inspect(`labflow-prod-${service}-1`, '.NetworkSettings.Networks') as Record<
        string,
        { IPAddress: string }
      >;
      return Object.values(joined).map((n) => ({ service, host: n.IPAddress, port }));
    };
    const targets = [
      ...at('api', 3000),
      ...at('postgres', 5432),
      ...at('gotrue', 9999),
      ...at('objectstore', 9000),
      ...at('mailpit', 1025),
      ...at('web', 8080),
      { service: 'internet', host: '1.1.1.1', port: 80 },
    ];
    const probe = `
      const net = require('node:net');
      const reaches = ({ host, port }) => new Promise((done) => {
        const s = net.connect({ host, port, timeout: 1500 });
        const end = (yes) => { s.destroy(); done(yes); };
        s.on('connect', () => end(true)).on('error', () => end(false)).on('timeout', () => end(false));
      });
      (async () => {
        const found = [];
        for (const t of ${JSON.stringify(targets)}) if (await reaches(t)) found.push(t.service);
        console.log(JSON.stringify(found));
      })();`;
    const found = (service: string) =>
      JSON.parse(inside(service, ['node', '-e', probe]).out) as string[];
    // The API is its only neighbour, and there it is a stranger like any other.
    expect(found('pictures')).toEqual(['api']);
    // The same probe finds them from where they can be found.
    expect(found('worker')).toEqual(expect.arrayContaining(['postgres', 'gotrue', 'objectstore']));
  }, 40_000);
});

describe('the login service', () => {
  it('refuses public sign up (REQ-ACC-21, CTL-23)', () => {
    const status = script(
      'api',
      `const r = await fetch(process.env.GOTRUE_URL + '/signup', {
         method: 'POST', headers: { 'content-type': 'application/json' },
         body: JSON.stringify({ email: 'signup-check@example.test', password: 'aaaa-bbbb-cccc-1' }),
       });
       console.log(r.status);`,
    );
    expect(status).toBeGreaterThanOrEqual(400);
    expect(status).toBeLessThan(500);
    expect(sql('postgres', "SELECT count(*) FROM auth.users WHERE email LIKE 'signup-check%'")).toBe('0'); // prettier-ignore
  });

  it('gives the API a token it could not have signed (SEC-C-02)', () => {
    const seen = script(
      'api',
      `import { createHmac } from 'node:crypto';
       const url = process.env.GOTRUE_URL + '/admin/users?per_page=1';
       const token = process.env.GOTRUE_ADMIN_TOKEN;
       const ask = async (t) => (await fetch(url, { headers: { authorization: 'Bearer ' + t } })).status;
       const part = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
       // Signed with the only thing the API does hold.
       const text = part({ alg: 'HS256', typ: 'JWT' }) + '.' + part({ role: 'service_role', aud: 'authenticated', exp: 4102444800 });
       const forged = text + '.' + createHmac('sha256', process.env.AUTH_SECRET).update(text).digest('base64url');
       console.log(JSON.stringify({
         alg: JSON.parse(Buffer.from(token.split('.')[0], 'base64url')).alg,
         works: await ask(token), forged: await ask(forged),
         names: Object.keys(process.env).filter((n) => /JWT/.test(n)),
       }));`,
    );
    expect(seen).toEqual({ alg: 'ES256', works: 200, forged: 403, names: [] });
  });

  it("isn't opened by its own shared secret (SEC-C-54)", () => {
    const settings = parseEnv(readFileSync(path.join(root, '.prod/settings.env'), 'utf8'));
    const secret = settings['GOTRUE_JWT_SECRET'];
    if (!secret) throw new Error('GOTRUE_JWT_SECRET is missing from .prod/settings.env');
    const part = (v: object): string => Buffer.from(JSON.stringify(v)).toString('base64url');
    const text = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ role: 'service_role', aud: 'authenticated', exp: 4102444800 })}`; // prettier-ignore
    const token = `${text}.${createHmac('sha256', secret).update(text).digest('base64url')}`;
    const status = script(
      'api',
      `const r = await fetch(process.env.GOTRUE_URL + '/admin/users?per_page=1', {
         headers: { authorization: 'Bearer ${token}' },
       });
       console.log(r.status);`,
    );
    expect(status).toBe(403);
  });
});

describe('the database', () => {
  it('has only encrypted connections over the network (SEC-C-14)', () => {
    const rows = sql(
      'postgres',
      `SELECT DISTINCT a.usename || ' ' || s.ssl || ' ' || s.version
         FROM pg_stat_activity a JOIN pg_stat_ssl s USING (pid)
        WHERE a.client_addr IS NOT NULL AND a.client_addr <> '127.0.0.1' ORDER BY 1`,
    ).split('\n');
    expect(rows).toEqual(
      expect.arrayContaining(['labflow_app true TLSv1.3', 'labflow_jobs true TLSv1.3']),
    );
    expect(rows.filter((r) => !r.includes(' true TLSv1.'))).toEqual([]);
  });

  it('refuses one without TLS', () => {
    const r = inside('postgres', ['psql', 'host=postgres user=labflow_app dbname=labflow sslmode=disable', '-c', 'SELECT 1']); // prettier-ignore
    expect(r.status).not.toBe(0);
    expect(r.err).toContain('no encryption');
  });

  it("isn't trusted under a name its certificate doesn't have", () => {
    const message = script(
      'api',
      `import { createDatabase } from '@labflow/db';
       const url = new URL(process.env.DATABASE_URL);
       url.hostname = 'labflow-prod-postgres-1';
       const db = createDatabase({ connectionString: url.href });
       const message = await db.verifyLogin().then(() => 'connected', (e) => e.code ?? e.message);
       console.log(JSON.stringify(message));`,
    );
    expect(message).toBe('ERR_TLS_CERT_ALTNAME_INVALID');
  });

  it('is migrated, and marked so that no seed runs here', () => {
    expect(Number(sql('labflow_owner', 'SELECT count(*) FROM platform.schema_migrations'))).toBeGreaterThan(9); // prettier-ignore
    expect(
      sql(
        'postgres',
        `SELECT s.setconfig FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase
          WHERE d.datname = 'labflow' AND s.setrole = 0`,
      ),
    ).toBe('{labflow.environment=production-like}');
  });
});

describe('the first platform owners (P1-01d, REQ-ACC-20)', () => {
  const owners = (...args: string[]) =>
    compose(
      ...['run', '--rm', '-T', '-e', 'RUN_BY=Test Operator'],
      ...['-e', 'OWNER_1_NAME=Test Owner 1', '-e', 'OWNER_1_EMAIL=owner1@example.test'],
      ...['-e', 'OWNER_2_NAME=Test Owner 2', '-e', 'OWNER_2_EMAIL=owner2@example.test'],
      'platform-owners',
      ...args,
    );
  const count = () => sql('labflow_owner', 'SELECT count(*) FROM platform.owners');

  // A stack that was used before already has them. Then only the refusal is left to see.
  it('are made once, with the real login service, after a preview', () => {
    if (count() === '0') {
      const preview = owners();
      expect(preview.out, preview.err).toContain('Nothing has changed yet');
      expect(count()).toBe('0');
      expect(owners('--confirm').out).toContain('Done.');
    }
    expect(count()).toBe('2');
    const again = owners('--confirm');
    expect(again.status).toBe(1);
    expect(again.err).toContain('already set up');
    expect(count()).toBe('2');
  });

  it("can't be made from the API's own container", () => {
    const r = inside('api', ['node', 'apps/api/dist/platform/first-owners-cli.js', '--confirm']);
    expect(r.status).toBe(1);
    expect(r.err).toContain('DATABASE_OWNER_URL');
  });
});

describe('the storage keys (SEC-C-36, architecture/20)', () => {
  /** Tries each call with one key, and gives the answers' status codes. */
  const tries = (
    service: 'api' | 'worker',
    key: 'S3' | 'SWEEP' | 'ERASE' | 'REPORTS' | 'ANCHOR',
    calls: readonly (readonly [
      method: string,
      bucket: 'files' | 'anchors',
      path?: string | undefined,
      query?: Record<string, string>,
    ])[],
  ): unknown =>
    script(
      service,
      `import { s3Request } from '@labflow/storage';
       const e = process.env;
       const out = [];
       for (const [method, bucket, key, query] of ${JSON.stringify(calls)}) {
         const r = await s3Request({
           endpoint: e.S3_ENDPOINT, region: e.S3_REGION, bucket: 'labflow-' + bucket,
           accessKey: e.${key}_ACCESS_KEY, secretKey: e.${key}_SECRET_KEY,
         }, { method, ...(key ? { key } : {}), query: query ?? (key ? {} : { 'list-type': '2' }), ...(method === 'PUT' ? { body: 'synthetic' } : {}) });
         await r.body?.cancel();
         out.push(r.status);
       }
       console.log(JSON.stringify(out));`,
    );
  const FILE = 'tenants/00000000-0000-4000-8000-00000000000a/key-check.txt';

  it('the API reads and writes files, and can do nothing else', () => {
    expect(
      tries('api', 'S3', [
        ['PUT', 'files', FILE],
        ['GET', 'files', FILE],
        ['DELETE', 'files', FILE],
        ['GET', 'files'],
        ['PUT', 'files', 'elsewhere/key-check.txt'],
        ['GET', 'anchors'],
        ['PUT', 'anchors', 'anchors/key-check.json'],
      ]),
    ).toEqual([200, 200, 403, 403, 403, 403, 403]);
  });

  it('the sweep lists and deletes, and can not read or write', () => {
    expect(
      tries('worker', 'SWEEP', [
        ['GET', 'files'],
        ['GET', 'files', FILE],
        ['PUT', 'files', FILE],
        ['GET', 'anchors'],
        ['DELETE', 'files', FILE],
      ]),
    ).toEqual([200, 403, 403, 403, 204]);
  });

  it('erasing works on every version of a request form, and on nothing else (SEC-C-78)', () => {
    const lab = 'tenants/00000000-0000-4000-8000-00000000000a';
    const form = `${lab}/request_form/2030/01/00000000-0000-4000-8000-000000000001.jpg`;
    const report = `${lab}/report_pdf/2030/01/00000000-0000-4000-8000-000000000002.pdf`;
    const put = tries('api', 'S3', [['PUT', 'files', form], ['PUT', 'files', form], ['PUT', 'files', report]]); // prettier-ignore
    expect(put).toEqual([200, 200, 200]);
    // The API's key, and the sweep's, can't see or delete an old version.
    const old = { versionId: '00000000-0000-4000-8000-000000000003' };
    for (const [service, key] of [
      ['api', 'S3'],
      ['worker', 'SWEEP'],
    ] as const) {
      expect(tries(service, key, [['GET', 'files', undefined, { versions: '' }], ['DELETE', 'files', form, old]])).toEqual([403, 403]); // prettier-ignore
    }
    expect(
      script(
        'worker',
        `import { eraseObject, s3Request } from '@labflow/storage';
         const e = process.env;
         const o = { endpoint: e.S3_ENDPOINT, region: e.S3_REGION, bucket: e.S3_BUCKET,
           accessKey: e.ERASE_ACCESS_KEY, secretKey: e.ERASE_SECRET_KEY };
         await eraseObject(o, '${form}');
         const other = await eraseObject(o, '${report}').then(() => 'erased', (x) => x.message);
         const out = [other];
         for (const [method, key] of [['GET', '${report}'], ['PUT', '${form}'], ['DELETE', '${report}']]) {
           const r = await s3Request(o, { method, key, ...(method === 'PUT' ? { body: 'x' } : {}) });
           await r.body?.cancel();
           out.push(r.status);
         }
         console.log(JSON.stringify(out));`,
      ),
    ).toEqual(['object storage refused to erase (403)', 403, 403, 403]);
    expect(tries('api', 'S3', [['GET', 'files', form], ['GET', 'files', report]])).toEqual([404, 200]); // prettier-ignore
  });

  it('reports and invoices are written with a key that can not read one, or anything else (P1-11b)', () => {
    const lab = 'tenants/00000000-0000-4000-8000-00000000000a';
    const at = (kind: string, ext: string) =>
      `${lab}/${kind}/2030/01/00000000-0000-4000-8000-000000000004.${ext}`;
    const [report, invoice, signature, form] = [at('report_pdf', 'pdf'), at('invoice_pdf', 'pdf'), at('signature', 'png'), at('request_form', 'jpg')]; // prettier-ignore
    expect(tries('api', 'S3', [['PUT', 'files', signature], ['PUT', 'files', form]])).toEqual([200, 200]); // prettier-ignore
    expect(
      tries('worker', 'REPORTS', [
        ['GET', 'files', signature],
        ['PUT', 'files', report],
        ['PUT', 'files', invoice],
        ['GET', 'files', report],
        ['GET', 'files', invoice],
        ['DELETE', 'files', report],
        ['PUT', 'files', signature],
        ['GET', 'files', form],
        ['GET', 'files'],
        ['GET', 'anchors'],
      ]),
    ).toEqual([200, 200, 200, 403, 403, 403, 403, 403, 403, 403]);
  });

  it('a PDF written over by a stolen key is still served as it was issued (SEC-C-81)', () => {
    const lab = 'tenants/00000000-0000-4000-8000-00000000000a';
    const report = `${lab}/report_pdf/2030/01/00000000-0000-4000-8000-000000000005.pdf`;
    const form = `${lab}/request_form/2030/01/00000000-0000-4000-8000-000000000006.jpg`;
    const call = (key: 'S3' | 'REPORTS', method: string, path: string, more: object) =>
      script(
        key === 'S3' ? 'api' : 'worker',
        `import { s3Request, versionOf } from '@labflow/storage';
         const e = process.env;
         const r = await s3Request({ endpoint: e.S3_ENDPOINT, region: e.S3_REGION, bucket: e.S3_BUCKET,
           accessKey: e.${key}_ACCESS_KEY, secretKey: e.${key}_SECRET_KEY },
           { method: '${method}', key: '${path}', ...${JSON.stringify(more)} });
         console.log(JSON.stringify({ status: r.status, version: versionOf(r), text: await r.text() }));`,
      ) as { status: number; version: string | null; text: string };
    const { version } = call('REPORTS', 'PUT', report, { body: 'issued' });
    expect(version).not.toBeNull();
    expect(call('REPORTS', 'PUT', report, { body: 'forged' }).status).toBe(200);
    expect(call('S3', 'GET', report, { query: { versionId: version } })).toMatchObject({ status: 200, text: 'issued' }); // prettier-ignore
    // Only PDFs: an older version of a request form stays out of reach.
    const old = call('S3', 'PUT', form, { body: 'photo' }).version;
    expect(call('S3', 'GET', form, { query: { versionId: old } }).status).toBe(403);
    expect(call('REPORTS', 'GET', report, { query: { versionId: version } }).status).toBe(403);
  });

  it('anchors are written and read, and never deleted', () => {
    const file = 'anchors/key-check/first.json';
    expect(
      tries('worker', 'ANCHOR', [
        ['PUT', 'anchors', file],
        ['GET', 'anchors', file],
        ['GET', 'anchors'],
        ['DELETE', 'anchors', file],
        ['GET', 'files'],
        ['PUT', 'files', FILE],
      ]),
    ).toEqual([200, 200, 200, 403, 403, 403]);
  });
});

describe('the containers', () => {
  const NAMES = [
    'api',
    'pictures',
    'worker',
    'web',
    'postgres',
    'gotrue',
    'objectstore',
    'mailpit',
  ];

  it.each(NAMES)('%s is healthy', (name) => {
    expect(inspect(`labflow-prod-${name}-1`, '.State.Health.Status')).toBe('healthy');
  });

  it('only the web app and the inbox have a port, on this machine only', () => {
    const open = NAMES.flatMap((name) => {
      const ports = inspect(`labflow-prod-${name}-1`, '.NetworkSettings.Ports') as Record<
        string,
        { HostIp: string; HostPort: string }[] | null
      >;
      return Object.values(ports).flatMap((p) => (p ?? []).map((b) => `${name} ${b.HostIp}:${b.HostPort}`)); // prettier-ignore
    });
    expect(open.sort()).toEqual(['mailpit 127.0.0.1:8026', 'web 127.0.0.1:8080']);
  });

  it('the worker has no way out to the internet', () => {
    const r = inside('worker', ['node', '-e', "fetch('http://1.1.1.1',{signal:AbortSignal.timeout(3000)}).then(()=>process.exit(0),()=>process.exit(7))"]); // prettier-ignore
    expect(r.status).toBe(7);
  });
});

describe('the nightly jobs', () => {
  // The sweep needs a good anchor first, so the order matters.
  it.each(['upkeep.anchor', 'upkeep.sweep', 'upkeep.tidy', 'upkeep.erase', 'upkeep.money'])(
    '%s works with production logins and limited keys',
    async (topic) => {
      const before = sql(
        'postgres',
        `UPDATE jobs.upkeep SET next_due = now(), last_ok_at = NULL WHERE topic = '${topic}';
         SELECT now();`,
      );
      expect(before).not.toBe('');
      // It looks at what is due when it starts, and then every 30 seconds.
      expect(compose('restart', 'worker').status).toBe(0);
      await expect
        .poll(
          () =>
            sql(
              'postgres',
              `SELECT last_ok_at IS NOT NULL FROM jobs.upkeep WHERE topic = '${topic}'`,
            ),
          { timeout: 40_000, interval: 500 },
        ) // prettier-ignore
        .toBe('t');
    },
  );

  it('the worker is healthy again after the restarts', async () => {
    await expect
      .poll(() => inspect('labflow-prod-worker-1', '.State.Health.Status'), { timeout: 40_000 })
      .toBe('healthy');
  });
});
