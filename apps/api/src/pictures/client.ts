// How the API has a picture cleaned (SEC-C-62, REQ-ACC-19,
// REQ-SET-02). The image library
// runs in the picture service (server.ts), which holds no secrets. Nothing the
// API loads may import clean.ts: a test checks it.
import { LOGO_MAX_BYTES, REQUEST_FORM_MAX_BYTES, SIGNATURE_MAX_BYTES } from '@labflow/contracts';

/** Three times the box on screen and on paper. */
export const SIGNATURE_BOX = { width: 840, height: 288 } as const;

/** A logo prints 56 px tall. This is over 400 dots per inch, and stays light (REQ-REP-05). */
export const LOGO_BOX = { width: 600, height: 240 } as const;
/** Less than half a report's 300 KB. At most one byte a pixel, so it always fits. */
export const LOGO_OUT_BYTES = 150_000;

/** A page at about 170 dots per inch: small print stays readable. */
export const REQUEST_FORM_BOX = { width: 2000, height: 2000 } as const;
/** The noisiest picture that fits the box comes out smaller than this. */
const REQUEST_FORM_OUT_BYTES = 3 * 1024 * 1024;

const PROBLEMS = ['too_big', 'not_an_image', 'blank', 'too_small'] as const;
export type PictureProblem = (typeof PROBLEMS)[number];
export class PictureRefusedError extends Error {
  override readonly name = 'PictureRefusedError';
  constructor(readonly problem: PictureProblem) {
    super(problem);
  }
}

/** The service is down, too slow, or gave an answer we don't accept. */
export class PictureServiceError extends Error {
  override readonly name = 'PictureServiceError';
}

export interface Pictures {
  /** A new, clean PNG. Throws PictureRefusedError when the picture can't be used. */
  cleanSignature(bytes: Uint8Array): Promise<Uint8Array>;
  /** The same for a lab's logo. */
  cleanLogo(bytes: Uint8Array): Promise<Uint8Array>;
  /** The same for a photo of a paper request, but a JPEG: a photo as PNG is far too heavy. */
  cleanRequestForm(bytes: Uint8Array): Promise<Uint8Array>;
}

interface Size {
  readonly width: number;
  readonly height: number;
}
const PNG_START = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const pngSize = (bytes: Buffer): Size | null =>
  bytes.length < 33 || !bytes.subarray(0, 16).equals(PNG_START)
    ? null
    : { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };

/** Walks the parts of a JPEG up to the one that holds its size. */
function jpegSize(bytes: Buffer): Size | null {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return null;
  let at = 2;
  while (at + 9 <= bytes.length && bytes[at] === 0xff) {
    const part = bytes[at + 1];
    // A plain or a progressive picture. The picture service makes no other.
    if (part === 0xc0 || part === 0xc2) {
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
}

interface Kind {
  readonly path: string;
  readonly box: { readonly width: number; readonly height: number };
  readonly maxIn: number;
  readonly maxOut: number;
  /** Its size by its own header. null: not the kind of file it should be. */
  readonly sizeOf: (bytes: Buffer) => Size | null;
}
const SIGNATURE: Kind = {
  path: '/signature',
  box: SIGNATURE_BOX,
  maxIn: SIGNATURE_MAX_BYTES,
  maxOut: SIGNATURE_MAX_BYTES,
  sizeOf: pngSize,
};
const LOGO: Kind = {
  path: '/logo',
  box: LOGO_BOX,
  maxIn: LOGO_MAX_BYTES,
  maxOut: LOGO_OUT_BYTES,
  sizeOf: pngSize,
};
const REQUEST_FORM: Kind = {
  path: '/request-form',
  box: REQUEST_FORM_BOX,
  maxIn: REQUEST_FORM_MAX_BYTES,
  maxOut: REQUEST_FORM_OUT_BYTES,
  sizeOf: jpegSize,
};

/** The right kind of picture, and it fits the box. */
function isClean(bytes: Buffer, { sizeOf, box }: Kind): boolean {
  const { width, height } = sizeOf(bytes) ?? { width: 0, height: 0 };
  return width > 0 && width <= box.width && height > 0 && height <= box.height;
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
  const clean = async (kind: Kind, bytes: Uint8Array): Promise<Uint8Array> => {
    if (bytes.length > kind.maxIn) throw new PictureRefusedError('too_big');
    let status: number;
    let answer: Buffer;
    try {
      const response = await fetch(new URL(kind.path, url), {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: Buffer.from(bytes),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = response.status;
      answer = await readUpTo(response, kind.maxOut);
    } catch (error) {
      if (error instanceof PictureServiceError) throw error;
      throw new PictureServiceError('the picture service did not answer');
    }
    if (status === 422) {
      const problem = PROBLEMS.find((p) => p === answer.toString('latin1'));
      if (problem) throw new PictureRefusedError(problem);
    }
    if (status !== 200 || !isClean(answer, kind)) {
      throw new PictureServiceError(`the picture service gave a bad answer (${String(status)})`);
    }
    return answer;
  };
  return {
    cleanSignature: (bytes) => clean(SIGNATURE, bytes),
    cleanLogo: (bytes) => clean(LOGO, bytes),
    cleanRequestForm: (bytes) => clean(REQUEST_FORM, bytes),
  };
}
