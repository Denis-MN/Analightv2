// The rules the production images and compose file must keep (P0-13, NFR-07,
// SEC-C-02, C-06, C-07, C-14, C-44, C-45). Reads files only, so it runs everywhere.
// tests/prod checks the real thing.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { WEB_SECURITY_HEADERS } from '../../apps/web/security-headers.js';
import { webServerConfig } from '../../scripts/web-server-config.mjs';

interface Service {
  image: string;
  mem_limit?: string;
  ports?: string[];
  profiles?: string[];
  volumes?: string[];
  networks?: string[] | Record<string, unknown>;
  privileged?: boolean;
  network_mode?: string;
  read_only?: boolean;
  cap_drop?: string[];
  security_opt?: string[];
  environment?: Record<string, string | number>;
  healthcheck?: { test: string[] };
  depends_on?: Record<string, { condition: string }>;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file: string): string => readFileSync(path.join(root, file), 'utf8');
interface Compose {
  services: Record<string, Service>;
  networks: Record<string, { internal?: boolean }>;
}
const load = (file: string): Compose => parse(read(file), { merge: true }) as Compose;
const { services, networks } = load('docker-compose.prod.yml');
const local = load('docker-compose.yml').services;
const all = Object.entries(services);
const running = all.filter(([, s]) => !s.profiles);
const ours = all.filter(([, s]) => s.image.startsWith('labflow-'));
const env = (name: string): Record<string, string | number> => services[name]?.environment ?? {};

describe('docker-compose.prod.yml', () => {
  it('has the whole system, and the one-off commands on their own', () => {
    expect(running.map(([n]) => n).sort()).toEqual(['api', 'gotrue', 'mailpit', 'objectstore', 'pictures', 'postgres', 'web', 'worker']); // prettier-ignore
    expect(all.length - running.length).toBe(3);
    expect(services['migrate']?.profiles).toEqual(['setup']);
    expect(services['platform-owners']?.profiles).toEqual(['setup']);
  });

  it.each(all)('%s: pinned, limited and locked down', (_name, s) => {
    // Ours are built here. Everything else is pinned by digest (SEC-C-07).
    if (!s.image.startsWith('labflow-')) expect(s.image).toMatch(/:v?\d+\.\d+[\w.-]*@sha256:[0-9a-f]{64}$/); // prettier-ignore
    expect(s.mem_limit).toMatch(/^\d+m$/);
    expect(s.privileged).toBeUndefined();
    expect(s.network_mode).toBeUndefined();
    expect(s.cap_drop).toEqual(['ALL']);
    expect(s.security_opt).toEqual(['no-new-privileges:true']);
    for (const port of s.ports ?? []) expect(port).toMatch(/^127\.0\.0\.1:/);
  });

  it('gives the shared services the same memory as the local stack, and fits the Mac', () => {
    for (const [name, s] of Object.entries(local)) {
      expect(services[name]?.mem_limit, name).toBe(s.mem_limit);
      expect(services[name]?.image.split('@')[0], name).toBe(s.image);
    }
    const total = running.reduce((sum, [, s]) => sum + Number.parseInt(s.mem_limit ?? '', 10), 0);
    // With the local stack (960 MB) it still fits Docker's 4 GB (doc 18).
    expect(total).toBeLessThanOrEqual(1792);
  });

  it.each(ours)('%s: read only, with no source mounted', (_name, s) => {
    expect(s.read_only).toBe(true);
    for (const v of s.volumes ?? []) expect(v).toBe('./.prod/ca.pem:/run/labflow/ca.pem:ro');
  });

  it.each(running)('%s has a health check', (_name, s) => {
    expect(s.healthcheck?.test.length).toBeGreaterThan(1);
  });

  it('starts the app only when what it needs is healthy', () => {
    // The picture service needs nothing.
    for (const [name, s] of ours.filter(([n, o]) => !o.profiles && n !== 'pictures')) {
      const needs = Object.values(s.depends_on ?? {});
      expect(needs.length, name).toBeGreaterThan(0);
      for (const n of needs) expect(n.condition, name).toBe('service_healthy');
    }
  });

  it('keeps the database, login service, storage and worker off any network with a way out', () => {
    expect(networks['data']?.internal).toBe(true);
    for (const name of [
      'postgres',
      'gotrue',
      'objectstore',
      'worker',
      'migrate',
      'storage-setup',
      'platform-owners',
    ]) {
      expect(services[name]?.networks, name).toEqual(['data']);
      expect(services[name]?.ports, name).toBeUndefined();
    }
  });

  it('gives the picture service no secrets, no files and no neighbour but the API (SEC-C-62)', () => {
    const s = services['pictures'];
    expect(s?.environment).toEqual({ PICTURES_HOST: '0.0.0.0', PICTURES_PORT: 3100 });
    expect(s?.volumes).toEqual([]);
    expect(s?.ports).toBeUndefined();
    expect(s?.networks).toEqual(['pictures']);
    expect(networks['pictures']?.internal).toBe(true);
    const near = all.filter(([, o]) => Object.values(o.networks ?? {}).includes('pictures'));
    expect(near.map(([n]) => n).sort()).toEqual(['api', 'pictures']);
  });

  it('checks the database certificate on every connection (SEC-C-14)', () => {
    const urls = all.flatMap(([, s]) =>
      Object.values(s.environment ?? {}).filter((v) => String(v).startsWith('postgres://')),
    );
    expect(urls.length).toBe(6);
    for (const url of urls) {
      expect(url).toContain('sslmode=verify-full&sslrootcert=/run/labflow/ca.pem');
    }
  });

  it('gives each container only the secrets it needs (SEC-C-02, C-22, C-45)', () => {
    const holders = (name: string): string[] =>
      all.filter(([, s]) => s.environment && name in s.environment).map(([n]) => n);
    expect(holders('GOTRUE_JWT_KEYS')).toEqual(['gotrue']);
    expect(holders('GOTRUE_JWT_SECRET')).toEqual(['gotrue']);
    expect(holders('GOTRUE_ADMIN_TOKEN').sort()).toEqual(['api', 'platform-owners']);
    expect(holders('AUTH_SECRET')).toEqual(['api']);
    expect(holders('MFA_KEYS')).toEqual(['api']);
    expect(holders('OUTBOX_SECRET').sort()).toEqual(['api', 'platform-owners', 'worker']);
    expect(holders('JOBS_DATABASE_URL')).toEqual(['worker']);
    // One-off commands only. Nothing that keeps running can sign in as the owner.
    expect(holders('DATABASE_OWNER_URL').sort()).toEqual(['migrate', 'platform-owners']);
    expect(holders('S3_SECRET_KEY').sort()).toEqual(['api', 'storage-setup']);
    expect(holders('SWEEP_SECRET_KEY').sort()).toEqual(['storage-setup', 'worker']);
    expect(holders('ERASE_SECRET_KEY').sort()).toEqual(['storage-setup', 'worker']);
    expect(holders('REPORTS_SECRET_KEY').sort()).toEqual(['storage-setup', 'worker']);
    // One makes the QR, the other copies the link (security/49).
    expect(holders('REPORT_CHECK_KEY').sort()).toEqual(['api', 'worker']);
    expect(holders('ANCHOR_SECRET_KEY').sort()).toEqual(['storage-setup', 'worker']);
    // Every one comes from .prod/, never from this file.
    for (const [, s] of all) {
      for (const [key, value] of Object.entries(s.environment ?? {})) {
        if (/PASSWORD$|SECRET|TOKEN$|JWT_KEYS$|MFA_KEYS$|ACCESS_KEY$|CHECK_KEY$/.test(key)) {
          expect(String(value), key).toMatch(/^\$\{\w+(:\?[^}]*)?\}$/);
        }
      }
    }
  });

  it('never calls itself local, so every laptop shortcut is off', () => {
    expect(env('api')['LABFLOW_ENV']).toBe('production-like');
    expect(env('worker')['LABFLOW_ENV']).toBe('production-like');
    expect(read('docker/prod/initdb/01-provision.sh')).toContain('environment=production-like');
  });

  it("trusts the web container's address and no other (security/14)", () => {
    const web = services['web']?.networks as { edge: { ipv4_address: string } };
    expect(env('api')['TRUSTED_PROXIES']).toBe(web.edge.ipv4_address);
  });

  it('hardens the login service at least as much as the local stack (SEC-C-06)', () => {
    // These differ on purpose: addresses, secrets, TLS, and no mail server at all.
    const differs = /URL$|URI_ALLOW_LIST$|SMTP|LOG_LEVEL$|JWT_SECRET$/;
    for (const [key, value] of Object.entries(local['gotrue']?.environment ?? {})) {
      if (!differs.test(key)) expect(env('gotrue')[key], key).toBe(value);
    }
    expect(env('gotrue')['GOTRUE_DISABLE_SIGNUP']).toBe('true');
    expect(Object.keys(env('gotrue')).filter((k) => k.includes('SMTP'))).toEqual([]);
  });
});

describe('docker/Dockerfile', () => {
  const dockerfile = read('docker/Dockerfile');

  it('pins every base image by digest (SEC-C-07)', () => {
    const stages = new Set([...dockerfile.matchAll(/^FROM \S+ AS (\S+)$/gm)].map((m) => m[1]));
    const bases = [...dockerfile.matchAll(/^FROM (\S+)/gm)].map((m) => m[1] ?? '');
    const outside = bases.filter((b) => !stages.has(b));
    expect(outside).toHaveLength(2);
    for (const base of outside) expect(base).toMatch(/@sha256:[0-9a-f]{64}$/);
  });

  it('takes no secrets', () => {
    expect(dockerfile).not.toMatch(/^ARG /m);
    expect(dockerfile).not.toMatch(/--secret|PASSWORD|TOKEN/);
  });

  it('takes the security fixes of the base system in both images', () => {
    for (const image of ['app', 'web']) {
      const stage = dockerfile.split(new RegExp(`^FROM \\S+ AS ${image}$`, 'm'))[1] ?? '';
      expect(stage.split(/^FROM /m)[0]).toMatch(/^(RUN| &&) apk upgrade --no-cache/m);
    }
  });

  it('starts from a list of what may go in', () => {
    const rules = read('.dockerignore').split('\n').filter((l) => l && !l.startsWith('#')); // prettier-ignore
    expect(rules[0]).toBe('*');
    for (const rule of ['**/.env*', '**/test', '**/node_modules', '**/dist']) {
      expect(rules).toContain(rule);
    }
    expect(rules.filter((r) => r.startsWith('!')).some((r) => /docs|\.prod|tests|\.git/.test(r))).toBe(false); // prettier-ignore
  });
});

describe('the web server settings', () => {
  it('carry the whole header list in every block that answers by itself', () => {
    const config = webServerConfig();
    const blocks = [...config.matchAll(/^ {2}location ([^{]+) \{\n([\s\S]*?)^ {2}\}/gm)];
    const picture =
      '~ ^/api/v1/labs/[0-9a-f-]+/(me/signature|settings/branding|visits/[0-9a-f-]+/request-form)$';
    expect(blocks.map((b) => b[1])).toEqual(['= /healthz', '= /api/v1/ready', '/api/', picture, '/assets/', '/']); // prettier-ignore
    const toApi = (name: string) => blocks.find((b) => b[1] === name)?.[2]?.replace(/^\s*client_max_body_size 2m;\n/, ''); // prettier-ignore
    // The bigger limit is the only difference: the same address and origin rules.
    expect(toApi(picture)).toBe(toApi('/api/'));
    expect(config.match(/client_max_body_size \S+;/g)).toEqual(['client_max_body_size 1m;', 'client_max_body_size 2m;']); // prettier-ignore
    for (const [, name, body] of blocks) {
      if (name === '/api/' || name === picture) continue;
      for (const [header, value] of Object.entries(WEB_SECURITY_HEADERS)) {
        expect(body, name).toContain(`add_header ${header} "${value}" always;`);
      }
    }
    expect(() => webServerConfig({ 'X-Bad': 'a"; return 200' })).toThrow(/safely/);
    expect(() => webServerConfig({ 'X-Bad': '$host' })).toThrow(/safely/);
  });
});
