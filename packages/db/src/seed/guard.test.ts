import { describe, expect, it } from 'vitest';
import {
  assertLocalMarker,
  assertSeedAllowed,
  markerFromConfig,
  SeedRefusedError,
} from './guard.js';

const ok = {
  databaseUrl: 'postgres://labflow_owner:secret-pw@localhost:5432/labflow',
  labflowEnv: 'local',
  nodeEnv: 'development',
};

describe('seed guard (NFR-12)', () => {
  it('allows the local database', () => {
    expect(() => {
      assertSeedAllowed(ok);
    }).not.toThrow();
  });

  it.each([
    'postgres://labflow_owner:pw@127.0.0.1:5432/labflow',
    'postgresql://labflow_owner:pw@[::1]:5432/labflow',
    'postgres://labflow_owner:pw@LOCALHOST:5433/labflow_test',
  ])('allows loopback URL %s', (databaseUrl) => {
    expect(() => {
      assertSeedAllowed({ ...ok, databaseUrl });
    }).not.toThrow();
  });

  it.each([
    ['LABFLOW_ENV missing', { labflowEnv: undefined }],
    ['LABFLOW_ENV staging', { labflowEnv: 'staging' }],
    ['LABFLOW_ENV Local (case)', { labflowEnv: 'Local' }],
    ['NODE_ENV production', { nodeEnv: 'production' }],
    ['URL missing', { databaseUrl: undefined }],
    ['URL empty', { databaseUrl: '' }],
    ['URL invalid', { databaseUrl: 'not a url' }],
    ['not postgres', { databaseUrl: 'mysql://u:p@localhost/labflow' }],
    ['remote host', { databaseUrl: 'postgres://u:p@db.servercore.ke:5432/labflow' }],
    ['remote IP', { databaseUrl: 'postgres://u:p@10.0.0.5:5432/labflow' }],
    ['compose service name', { databaseUrl: 'postgres://u:p@postgres:5432/labflow' }],
    ['host override', { databaseUrl: 'postgres://u:p@localhost/labflow?host=db.example.ke' }],
    ['hostaddr override', { databaseUrl: 'postgres://u:p@localhost/labflow?hostaddr=10.0.0.5' }],
    ['no database name', { databaseUrl: 'postgres://u:p@localhost:5432/' }],
    ['production db name', { databaseUrl: 'postgres://u:p@localhost/labflow_prod' }],
    ['staging db name', { databaseUrl: 'postgres://u:p@localhost/labflow_staging' }],
    ['rehearsal db name', { databaseUrl: 'postgres://u:p@localhost/rehearsal_01' }],
    ['tunnelled live db', { databaseUrl: 'postgres://u:p@localhost:6543/labflow_live' }],
    ['restore db name', { databaseUrl: 'postgres://u:p@localhost/restore_check' }],
    ['production user', { databaseUrl: 'postgres://prod_owner:p@localhost/labflow' }],
    ['db not on allow list', { databaseUrl: 'postgres://u:p@localhost/labflow_copy' }],
    ['db name with odd case', { databaseUrl: 'postgres://u:p@localhost/LabFlow' }],
    ['PGHOST set', { pgHost: 'db.example.ke' }],
    ['PGHOSTADDR set', { pgHostAddr: '10.0.0.5' }],
    ['PGOPTIONS set', { pgOptions: '-c labflow.environment=local' }],
    ['options in URL', { databaseUrl: 'postgres://u:p@localhost/labflow?options=-c%20x%3Dy' }],
    ['OPTIONS in URL', { databaseUrl: 'postgres://u:p@localhost/labflow?OPTIONS=x' }],
  ])('refuses: %s', (_label, change) => {
    expect(() => {
      assertSeedAllowed({ ...ok, ...change });
    }).toThrow(SeedRefusedError);
  });

  it('never puts the password in the error message', () => {
    let message = '';
    try {
      assertSeedAllowed({
        ...ok,
        databaseUrl: 'postgres://u:super-secret-pw@db.example.ke/labflow',
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('not localhost');
    expect(message).not.toContain('super-secret-pw');
  });
});

describe('local marker (SEC-C-04)', () => {
  it('passes when the database reads "local"', () => {
    expect(() => {
      assertLocalMarker('local');
    }).not.toThrow();
  });

  it.each([null, undefined, '', 'staging', 'production', 'Local', ' local'])(
    'refuses marker %o',
    (marker) => {
      expect(() => {
        assertLocalMarker(marker);
      }).toThrow(SeedRefusedError);
    },
  );
});

describe('reading the marker from the catalog (SEC-C-11)', () => {
  it.each([
    [['labflow.environment=local'], 'local'],
    [['search_path=app', 'labflow.environment=local'], 'local'],
    [['labflow.environment=staging'], 'staging'],
    [['search_path=app'], null],
    [[], null],
    [null, null],
  ])('%o gives %o', (config, expected) => {
    expect(markerFromConfig(config)).toBe(expected);
  });
});
