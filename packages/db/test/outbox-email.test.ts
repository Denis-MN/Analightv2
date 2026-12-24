// Sealed emails (P0-10a, security/21 Q4, REQ-CMP-04).
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createEmailOpener,
  createEmailSealer,
  INVITATION_TOPIC,
  IDENTITY_TOPIC,
  type Email,
} from '../src/outbox/email.js';

const SECRET = 'outbox-test-auth-secret-not-for-real';
const ID = randomUUID();
const EMAIL: Email = {
  kind: 'reset_password',
  to: 'person@example.test',
  link: 'https://app.example.test/reset-password#t=synthetic',
};
const sealed = createEmailSealer(SECRET).seal(ID, IDENTITY_TOPIC, EMAIL);
const opener = createEmailOpener(SECRET);

describe('a sealed email', () => {
  it('opens for its own row and topic', () => {
    expect(opener.open(ID, IDENTITY_TOPIC, sealed)).toEqual(EMAIL);
  });

  it('shows nothing, in either encoding', () => {
    for (const text of [sealed, Buffer.from(sealed, 'base64url').toString('latin1')]) {
      expect(text).not.toContain('example.test');
      expect(text).not.toContain('reset');
    }
  });

  it('differs every time', () => {
    expect(createEmailSealer(SECRET).seal(ID, IDENTITY_TOPIC, EMAIL)).not.toBe(sealed);
  });

  it('will not open for another row, another topic or another key', () => {
    expect(opener.open(randomUUID(), IDENTITY_TOPIC, sealed)).toBeNull();
    expect(opener.open(ID, INVITATION_TOPIC, sealed)).toBeNull();
    const other = createEmailOpener('another-test-auth-secret-not-for-real');
    expect(other.open(ID, IDENTITY_TOPIC, sealed)).toBeNull();
  });

  it('will not open once changed or cut short', () => {
    const blob = Buffer.from(sealed, 'base64url');
    for (const at of [0, 12, 28, blob.length - 1]) {
      const changed = Buffer.from(blob);
      changed[at] = (changed[at] ?? 0) ^ 1;
      expect(opener.open(ID, IDENTITY_TOPIC, changed.toString('base64url'))).toBeNull();
    }
    for (const size of [0, 5, 20, 28]) {
      const cut = blob.subarray(0, size).toString('base64url');
      expect(opener.open(ID, IDENTITY_TOPIC, cut)).toBeNull();
    }
  });

  it('refuses a short root secret', () => {
    expect(() => createEmailSealer('short')).toThrow();
    expect(() => createEmailOpener('short')).toThrow();
  });
});
