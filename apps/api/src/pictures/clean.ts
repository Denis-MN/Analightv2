// A signature picture, made safe to keep and to draw on a report (P1-01b,
// REQ-ACC-19, architecture/06). The upload itself is never stored. It is opened,
// turned the right way up, put on white, trimmed and written again as a new PNG,
// so hidden data, metadata (a phone's location) and tricks in the file are gone.
// Runs in the picture service only (SEC-C-62, server.ts).
import sharp from 'sharp';
import { SIGNATURE_MAX_BYTES } from '@labflow/contracts';
import { SIGNATURE_BOX, SignatureRefusedError } from './client.js';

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

export async function cleanSignature(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length > SIGNATURE_MAX_BYTES) throw new SignatureRefusedError('too_big');
  if (!isPicture(bytes)) throw new SignatureRefusedError('not_an_image');
  let upright: Buffer;
  let blank: boolean;
  try {
    const image = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'error' });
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
    throw new SignatureRefusedError('not_an_image');
  }
  if (blank) throw new SignatureRefusedError('blank');
  const trimmed = await sharp(upright)
    .trim({ threshold: 30 })
    .png()
    .toBuffer({ resolveWithObject: true });
  if (trimmed.info.width < MIN_SIDE || trimmed.info.height < MIN_SIDE) {
    throw new SignatureRefusedError('blank');
  }
  return sharp(trimmed.data)
    .resize({ ...SIGNATURE_BOX, fit: 'inside', withoutEnlargement: true })
    .png({ compressionLevel: 9 })
    .toBuffer();
}
