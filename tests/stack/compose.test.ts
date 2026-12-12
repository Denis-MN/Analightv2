// Keeps the local stack safe and small (P0-02, NFR-12, PM handoff "Mac has 8 GB").
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

interface Service {
  image?: string;
  mem_limit?: string;
  ports?: string[];
  profiles?: string[];
  privileged?: boolean;
  network_mode?: string;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const compose = parse(readFileSync(path.join(root, 'docker-compose.yml'), 'utf8')) as {
  services: Record<string, Service>;
};
const services = Object.entries(compose.services);

function megabytes(limit: string): number {
  const match = /^(\d+)([mg])$/i.exec(limit);
  if (!match?.[1] || !match[2]) throw new Error(`Unreadable mem_limit ${limit}`);
  return Number(match[1]) * (match[2].toLowerCase() === 'g' ? 1024 : 1);
}

describe('local stack (docker-compose.yml)', () => {
  it.each(services)('%s has a memory limit', (_name, service) => {
    expect(service.mem_limit).toBeDefined();
  });

  it('fits in 1.5 GB of the 4 GB Docker budget, leaving room for later services', () => {
    const total = services.reduce((sum, [, s]) => sum + megabytes(s.mem_limit ?? '0m'), 0);
    expect(total).toBeLessThanOrEqual(1536);
  });

  it.each(services)('%s publishes ports on 127.0.0.1 only', (_name, service) => {
    for (const port of service.ports ?? []) {
      expect(port.startsWith('127.0.0.1:')).toBe(true);
    }
  });

  it.each(services)('%s pins an exact image version', (_name, service) => {
    expect(service.image).toMatch(/:v?\d+\.\d+(\.\d+)?/);
    expect(service.image).not.toMatch(/:latest$|:edge$/);
  });

  it.each(services)('%s is not privileged and uses its own network', (_name, service) => {
    expect(service.privileged).not.toBe(true);
    expect(service.network_mode).toBeUndefined();
  });

  it('starts only Postgres by default; everything else is behind a profile', () => {
    const defaults = services.filter(([, s]) => !s.profiles?.length).map(([name]) => name);
    expect(defaults).toEqual(['postgres']);
  });

  it('keeps public signup off on the login service (CTL-23)', () => {
    const env = (compose.services['gotrue'] as { environment?: Record<string, unknown> })
      .environment;
    expect(env?.['GOTRUE_DISABLE_SIGNUP']).toBe('true');
  });

  it('hardens the login service (SEC-C-06, security/15 answer 2)', () => {
    const env = (compose.services['gotrue'] as { environment?: Record<string, unknown> })
      .environment;
    expect(env?.['GOTRUE_URI_ALLOW_LIST']).toBe('http://localhost:5173');
    expect(Number(env?.['GOTRUE_PASSWORD_MIN_LENGTH'])).toBeGreaterThanOrEqual(10);
    expect(env?.['GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_REAUTHENTICATION']).toBe('true');
    expect(env?.['GOTRUE_MFA_TOTP_ENROLL_ENABLED']).toBe('false');
    expect(env?.['GOTRUE_MFA_TOTP_VERIFY_ENABLED']).toBe('false');
  });
});
