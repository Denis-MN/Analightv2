// The code in a report's QR (P1-11b, REQ-REP-06, D-40, security/49).
//
// 128 bits, worked out from the version's id with a key used for nothing else. The
// database keeps only its SHA-256, so a copy of the database opens no check page. The
// API and the worker hold the key: one to copy the link, the other to print the QR.
import { createHash, createHmac } from 'node:crypto';

const MIN_KEY = 32;

export interface CheckCodes {
  /** 22 letters, digits, - and _. */
  codeOf(reportVersionId: string): string;
  /** The address the QR holds. */
  linkOf(reportVersionId: string): string;
}

export const checkHash = (code: string): string => createHash('sha256').update(code).digest('hex');

/** key: REPORT_CHECK_KEY. webUrl: where people open the check page. */
export function createCheckCodes(key: string, webUrl: string): CheckCodes {
  if (key.length < MIN_KEY) throw new Error('REPORT_CHECK_KEY is too short');
  const codeOf = (id: string): string =>
    createHmac('sha256', key)
      .update(`report-check\n${id.toLowerCase()}`)
      .digest()
      .subarray(0, 16)
      .toString('base64url');
  return { codeOf, linkOf: (id) => `${webUrl}/r/${codeOf(id)}` };
}
