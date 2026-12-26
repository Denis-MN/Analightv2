// How the API has a picture cleaned (SEC-C-62, REQ-ACC-19). The image library
// runs in the picture service (server.ts), which holds no secrets. Nothing the
// API loads may import clean.ts: a test checks it.
import { SIGNATURE_MAX_BYTES } from '@labflow/contracts';

/** Three times the box on screen and on paper. */
export const SIGNATURE_BOX = { width: 840, height: 288 } as const;

const PROBLEMS = ['too_big', 'not_an_image', 'blank'] as const;
export type SignatureProblem = (typeof PROBLEMS)[number];
export class SignatureRefusedError extends Error {
  override readonly name = 'SignatureRefusedError';
  constructor(readonly problem: SignatureProblem) {
    super(problem);
  }
}

/** The service is down, too slow, or gave an answer we don't accept. */
export class PictureServiceError extends Error {
  override readonly name = 'PictureServiceError';
}

export interface Pictures {
  /** A new, clean PNG. Throws SignatureRefusedError when the picture can't be used. */
  cleanSignature(bytes: Uint8Array): Promise<Uint8Array>;
}

const PNG_START = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

/** A PNG that fits the box, by its own header. */
function isCleanPng(bytes: Buffer): boolean {
  if (bytes.length < 33 || !bytes.subarray(0, 16).equals(PNG_START)) return false;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width > 0 && width <= SIGNATURE_BOX.width && height > 0 && height <= SIGNATURE_BOX.height;
}

/** Reads at most `max` bytes, whatever length the other side claims. */
async function readUpTo(response: Response, max: number): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > max) throw new PictureServiceError('the answer is too long');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/**
 * The service opens files from people, so its answers are checked like theirs:
 * a flaw in the image library must not become a way into the API.
 */
export function pictureService(url: string, timeoutMs = 10_000): Pictures {
  return {
    async cleanSignature(bytes) {
      if (bytes.length > SIGNATURE_MAX_BYTES) throw new SignatureRefusedError('too_big');
      let status: number;
      let answer: Buffer;
      try {
        const response = await fetch(new URL('/signature', url), {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream' },
          body: Buffer.from(bytes),
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        });
        status = response.status;
        answer = await readUpTo(response, SIGNATURE_MAX_BYTES);
      } catch (error) {
        if (error instanceof PictureServiceError) throw error;
        throw new PictureServiceError('the picture service did not answer');
      }
      if (status === 422) {
        const problem = PROBLEMS.find((p) => p === answer.toString('latin1'));
        if (problem) throw new SignatureRefusedError(problem);
      }
      if (status !== 200 || !isCleanPng(answer)) {
        throw new PictureServiceError(`the picture service gave a bad answer (${String(status)})`);
      }
      return answer;
    },
  };
}
