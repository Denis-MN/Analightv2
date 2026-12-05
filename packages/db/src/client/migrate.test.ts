// Transaction control detection for the migration runner (SEC-C-15).
import { describe, expect, it } from 'vitest';
import { findTransactionControl } from './migrate.js';

describe('findTransactionControl', () => {
  it.each([
    'BEGIN;\nCREATE TABLE app.x (id int);\nCOMMIT;',
    'CREATE TABLE app.x (id int);\ncommit;',
    'CREATE TABLE app.x (id int); END;',
    'ROLLBACK;',
    'START TRANSACTION;',
    'SAVEPOINT a;',
    'RELEASE SAVEPOINT a;',
    'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;',
    'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;',
    "PREPARE TRANSACTION 'x';",
    '-- leading comment\nbegin\n;',
    'CREATE TABLE app.x (id int);\n  /* note */ Commit',
  ])('finds it in %j', (sql) => {
    expect(findTransactionControl(sql)).not.toBeNull();
  });

  it.each([
    'CREATE TABLE app.x (id int);',
    // plpgsql bodies have BEGIN and END inside dollar quotes.
    `CREATE FUNCTION app.f() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       RETURN NEW;
     END
     $$;`,
    `CREATE FUNCTION app.g() RETURNS void LANGUAGE plpgsql AS $body$ BEGIN COMMIT; END $body$;`,
    "COMMENT ON TABLE app.x IS 'commit; begin';",
    '-- COMMIT;\nSELECT 1;',
    '/* BEGIN; /* nested */ COMMIT; */ SELECT 1;',
    'CREATE TABLE app."begin" (id int);',
    "SELECT 'it''s; COMMIT';",
  ])('ignores it in %j', (sql) => {
    expect(findTransactionControl(sql)).toBeNull();
  });

  it('accepts the real foundations migration', async () => {
    const { readFile } = await import('node:fs/promises');
    const sql = await readFile(
      new URL('../../migrations/0000_foundations.sql', import.meta.url),
      'utf8',
    );
    expect(findTransactionControl(sql)).toBeNull();
  });
});
