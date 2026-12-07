// redact() with patient-like fixtures (REQ-NFR-13, CTL-72, doc 14 "Code
// level" 1). Every value below is synthetic (D-45, D-73).
import { describe, expect, it } from 'vitest';
import { errorFields, REDACTED, redact, safeMessage } from './redact.js';

const ID = '7d2c3f9a-1b4e-4c6d-8e9f-0a1b2c3d4e5f';

// Shapes of data that must never reach a log line.
const PHI_LIKE = {
  patientName: 'Synthetic Person',
  name: 'Synthetic Person',
  phone: '+254700000001',
  email: 'person@example.test',
  nationalId: '00000001',
  dob: '1990-01-01',
  result: '5.6 mmol/L',
  notes: 'Synthetic notes',
  body: { patient: { name: 'Synthetic Person' } },
  query: 'q=Synthetic',
  url: '/api/v1/labs/x/patients?name=Synthetic',
  headers: { cookie: 'session=abc' },
  token: 'invite-token-value',
};

describe('redact', () => {
  it('replaces every value whose key is not on the allow list', () => {
    const out = redact(PHI_LIKE);
    expect(Object.keys(out)).toEqual(Object.keys(PHI_LIKE));
    for (const value of Object.values(out)) expect(value).toBe(REDACTED);
  });

  it('keeps allowed keys with the right shape', () => {
    const safe = {
      level: 'info',
      time: 1_700_000_000_000,
      requestId: 'req-1.a:b',
      tenantId: ID,
      userId: ID,
      route: '/api/v1/labs/:labId/patients/:patientId',
      method: 'POST',
      statusCode: 201,
      durationMs: 12.5,
      code: 'VALIDATION_FAILED',
      msg: 'request.completed',
    };
    expect(redact(safe)).toEqual(safe);
  });

  it.each([
    ['tenantId', 'Synthetic Person'],
    ['userId', 'person@example.test'],
    ['requestId', 'name=Synthetic Person'],
    ['route', '/api/v1/labs/7d2c3f9a-1b4e-4c6d-8e9f-0a1b2c3d4e5f/patients'],
    ['route', '/api/v1/health?name=Synthetic'],
    ['route', '/api/v1/patients/Synthetic Person'],
    ['method', 'Synthetic'],
    ['statusCode', '200; name=Synthetic'],
    ['code', 'Key (phone)=(+254700000001)'],
    ['msg', 'patient Synthetic Person arrived'],
    ['stack', 'Synthetic Person'],
    ['level', 'Synthetic'],
  ])('redacts %s when its value has the wrong shape', (key, value) => {
    expect(redact({ [key]: value })[key]).toBe(REDACTED);
  });

  it('redacts nested objects even under allowed keys', () => {
    expect(redact({ tenantId: { id: ID } })).toEqual({ tenantId: REDACTED });
  });

  it('never keeps an error message', () => {
    const error = Object.assign(
      new Error('Key (phone)=(+254700000001) exists for Synthetic Person'),
      {
        code: '23505',
        detail: 'Synthetic Person',
      },
    );
    const out = redact({ err: error, msg: 'request.failed' });
    expect(out['errorClass']).toBe('Error');
    expect(out['code']).toBe('23505');
    expect(JSON.stringify(out)).not.toMatch(/Synthetic|254700000001/);
    expect(out['stack']).toEqual(expect.arrayContaining([expect.stringMatching(/^at /)]));
  });

  it('drops a message line made to look like a stack frame', () => {
    const error = new Error('first line\n    at Synthetic Person (0700000001)');
    expect(JSON.stringify(errorFields(error))).not.toContain('Synthetic');
  });

  it('copes with things that are not errors', () => {
    expect(errorFields('Synthetic Person')).toEqual({ errorClass: REDACTED });
    expect(errorFields(null)).toEqual({ errorClass: REDACTED });
    // The made-up name is refused, so the class falls back to the constructor.
    expect(redact({ error: { name: 'Synthetic Person', message: 'x' } })).toEqual({
      errorClass: 'Object',
    });
  });

  it('allows only event names as messages', () => {
    expect(safeMessage('request.completed')).toBe('request.completed');
    expect(safeMessage('Server listening at http://127.0.0.1:3000')).toBe(REDACTED);
    expect(safeMessage(42)).toBe(REDACTED);
  });
});
