// A signature, a logo or a photo of a paper request, made safe to keep, to show and
// to draw on a report (P1-01b, P1-02c, P1-08c, REQ-ACC-19, REQ-SET-02, D-105,
// architecture/06). The upload itself is never stored. It is opened,
// turned the right way up, put on white, trimmed (not a request) and written again as a new PNG,
// so hidden data, metadata (a phone's location) and tricks in the file are gone.
// Runs in the picture service only (SEC-C-62, server.ts).
import sharp from 'sharp';
import {
  LOGO_MAX_BYTES,
  LOGO_MIN_WIDTH,
  REQUEST_FORM_MAX_BYTES,
  SIGNATURE_MAX_BYTES,
} from '@labflow/contracts';
import { LOGO_BOX, REQUEST_FORM_BOX, SIGNATURE_BOX, PictureRefusedError } from './client.js';

const startsWith = (bytes: Uint8Array, start: readonly number[]): boolean =>
  start.every((b, i) => bytes[i] === b);
/** PNG or JPEG by the first bytes, whatever anybody calls it. */
const isPicture = (bytes: Uint8Array): boolean =>
  startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ||
  startsWith(bytes, [0xff, 0xd8, 0xff]);

/** Bigger than any phone picture under 1 MB, and small enough to open in memory. */
const MAX_PIXELS = 16_000_000;
/** Smaller than this after trimming is a dot, not a signature. */
const MIN_SIDE = 12;

// The image library opens PNG and JPEG and nothing else, keeps no cache and uses
// one thread per picture. It reads bytes from people, so less is better.
sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({ operation: ['VipsForeignLoadPngBuffer', 'VipsForeignLoadJpegBuffer'] });
sharp.cache(false);
sharp.concurrency(1);

/**
 * Opens a picture, turns it the right way up and puts it on white. Throws when it
 * isn't a picture, is too narrow, or shows nothing.
 */
async function opened(
  bytes: Uint8Array,
  { maxBytes, minWidth }: { maxBytes: number; minWidth: number },
): Promise<Buffer> {
  if (bytes.length > maxBytes) throw new PictureRefusedError('too_big');
  if (!isPicture(bytes)) throw new PictureRefusedError('not_an_image');
  let upright: Buffer;
  let width: number;
  let blank: boolean;
  try {
    const image = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'error' });
    width = (await image.metadata()).autoOrient.width;
    // Big pictures shrink first, so the steps after this are cheap.
    upright = await image
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true })
      .toColourspace('srgb')
      .png()
      .toBuffer();
    const { channels } = await sharp(upright).stats();
    blank = channels.every((c) => c.max - c.min < 40);
  } catch {
    // The library's message could describe the file. Ours says enough.
    throw new PictureRefusedError('not_an_image');
  }
  if (width < minWidth) throw new PictureRefusedError('too_small');
  if (blank) throw new PictureRefusedError('blank');
  return upright;
}

/** The same, with the empty edges cut off. */
async function trimmed(
  bytes: Uint8Array,
  { edge, ...limits }: { maxBytes: number; minWidth: number; edge: number },
): Promise<Buffer> {
  const { data, info } = await sharp(await opened(bytes, limits))
    .trim({ threshold: edge })
    .png()
    .toBuffer({ resolveWithObject: true });
  if (info.width < MIN_SIDE || info.height < MIN_SIDE) throw new PictureRefusedError('blank');
  return data;
}

export async function cleanSignature(bytes: Uint8Array): Promise<Uint8Array> {
  const picture = await trimmed(bytes, { maxBytes: SIGNATURE_MAX_BYTES, minWidth: 1, edge: 30 });
  return sharp(picture)
    .resize({ ...SIGNATURE_BOX, fit: 'inside', withoutEnlargement: true })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/**
 * At most 256 colours, one byte a pixel: a photo of a logo can't make reports heavy.
 * Effort 3 looks the same as the default 7 and is eight times faster on a noisy one.
 */
export async function cleanLogo(bytes: Uint8Array): Promise<Uint8Array> {
  const picture = await trimmed(bytes, {
    maxBytes: LOGO_MAX_BYTES,
    minWidth: LOGO_MIN_WIDTH,
    edge: 10,
  });
  return sharp(picture)
    .resize({ ...LOGO_BOX, fit: 'inside', withoutEnlargement: true })
    .png({ compressionLevel: 9, palette: true, effort: 3 })
    .toBuffer();
}

/** Narrower than this, nobody can read a form. */
const REQUEST_FORM_MIN_WIDTH = 400;

/** The whole page, as a new JPEG. Nothing is trimmed: a form's edge can hold a stamp. */
export async function cleanRequestForm(bytes: Uint8Array): Promise<Uint8Array> {
  const picture = await opened(bytes, {
    maxBytes: REQUEST_FORM_MAX_BYTES,
    minWidth: REQUEST_FORM_MIN_WIDTH,
  });
  return sharp(picture)
    .resize({ ...REQUEST_FORM_BOX, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer();
}
