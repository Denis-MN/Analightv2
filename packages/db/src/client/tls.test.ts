import { describe, expect, it } from 'vitest';
import { migrate } from './migrate.js';
import { createPool } from './pool.js';
import { assertVerifiedTls, DatabaseTlsError } from './tls.js';

const FAR = 'postgres://labflow_app:not-a-real-pw@db.example.test:5432/labflow';

describe('database TLS (SEC-C-14)', () => {
  it.each([
    'postgres://labflow_app:pw@localhost:5432/labflow',
    'postgres://labflow_app:pw@127.0.0.1:5432/labflow',
    'postgres://labflow_app:pw@[::1]:5432/labflow',
    `${FAR}?sslmode=verify-full`,
    `${FAR}?sslmode=verify-full&sslrootcert=/run/labflow/ca.pem`,
  ])('accepts %s', (url) => {
    expect(() => {
      assertVerifiedTls(url);
    }).not.toThrow();
  });

  it.each([
    ['no mode', FAR],
    ['disable', `${FAR}?sslmode=disable`],
    ['require', `${FAR}?sslmode=require`],
    ['verify-ca', `${FAR}?sslmode=verify-ca`],
    ['no-verify', `${FAR}?sslmode=no-verify`],
    ['two modes', `${FAR}?sslmode=verify-full&sslmode=disable`],
    ['two modes, other case', `${FAR}?sslmode=verify-full&SSLMODE=disable`],
    ['ssl switched off', `${FAR}?sslmode=verify-full&ssl=false`],
    ['compat mode', `${FAR}?sslmode=verify-full&uselibpqcompat=true`],
    ['a local URL that goes elsewhere', 'postgres://u:pw@localhost/labflow?host=db.example.test'],
    ['compose service name', 'postgres://u:pw@postgres:5432/labflow'],
    ['no host', 'postgres:///labflow'],
    ['not a URL', 'labflow'],
  ])('refuses: %s', (_label, url) => {
    expect(() => {
      assertVerifiedTls(url);
    }).toThrow(DatabaseTlsError);
  });

  it('never repeats the password', () => {
    expect(() => {
      assertVerifiedTls(FAR);
    }).toThrow(/^(?!.*not-a-real-pw)/);
  });

  it('guards the pool and the migration runner', async () => {
    expect(() => createPool({ connectionString: FAR })).toThrow(DatabaseTlsError);
    await expect(
      migrate(FAR, new URL('../../migrations', import.meta.url).pathname.replaceAll('%20', ' ')),
    ).rejects.toThrow(DatabaseTlsError);
  });
});
