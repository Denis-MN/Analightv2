// Cleaning a signature picture (P1-01b, REQ-ACC-19). Every picture is drawn here:
// plain shapes, never a real signature (D-45).
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { cleanSignature } from '../src/pictures/clean.js';
import { SignatureRefusedError } from '../src/pictures/client.js';

const block = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 3, background } })
    .png()
    .toBuffer();

/** Dark ink, 120 by 40, on a 600 by 400 page. */
async function drawing() {
  return sharp(await block(600, 400, '#ffffff')).composite([
    { input: await block(120, 40, '#101018'), left: 200, top: 100 },
  ]);
}
const problem = async (bytes: Uint8Array): Promise<string> => {
  try {
    await cleanSignature(bytes);
    return 'accepted';
  } catch (error) {
    if (!(error instanceof SignatureRefusedError)) throw error;
    return error.problem;
  }
};

describe('cleanSignature()', () => {
  it('makes a trimmed PNG with no metadata from a PNG or a JPEG', async () => {
    const tagged = (await drawing()).withExif({ IFD0: { Copyright: 'synthetic-tag' } });
    for (const bytes of [
      await tagged.clone().png().toBuffer(),
      await tagged.clone().jpeg().toBuffer(),
    ]) {
      expect(bytes.includes('synthetic-tag')).toBe(true);
      const out = Buffer.from(await cleanSignature(bytes));
      const m = await sharp(out).metadata();
      expect(m.format).toBe('png');
      expect(m.exif).toBeUndefined();
      expect(out.includes('synthetic-tag')).toBe(false);
      expect(Math.abs(m.width - 120)).toBeLessThanOrEqual(6);
      expect(Math.abs(m.height - 40)).toBeLessThanOrEqual(6);
    }
  });

  it('drops anything hidden after the picture', async () => {
    const bytes = Buffer.concat([
      await (await drawing()).png().toBuffer(),
      Buffer.from('<script>synthetic</script>'),
    ]);
    const out = Buffer.from(await cleanSignature(bytes));
    expect(out.includes('<script>')).toBe(false);
  });

  it('turns a phone picture the right way up', async () => {
    const sideways = await (await drawing()).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const m = await sharp(await cleanSignature(sideways)).metadata();
    expect(m.height).toBeGreaterThan(m.width);
  });

  it('puts ink from a see-through PNG on white', async () => {
    const clear = await sharp({
      create: { width: 300, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .composite([{ input: await block(100, 50, '#101018'), left: 20, top: 20 }])
      .png()
      .toBuffer();
    const m = await sharp(await cleanSignature(clear)).metadata();
    expect(m.hasAlpha).toBe(false);
    expect(m.width).toBeLessThan(120);
  });

  it('never keeps more than the report needs', async () => {
    const wide = await sharp(await block(3000, 1500, '#ffffff'))
      .composite([{ input: await block(2600, 700, '#101018'), left: 100, top: 100 }])
      .png()
      .toBuffer();
    const m = await sharp(await cleanSignature(wide)).metadata();
    expect(m.width).toBeLessThanOrEqual(840);
    expect(m.height).toBeLessThanOrEqual(288);
  });

  it('refuses what is not a PNG or JPEG, whatever it says it is', async () => {
    const png = await (await drawing()).png().toBuffer();
    expect(await problem(Buffer.from('%PDF-1.7 synthetic'))).toBe('not_an_image');
    expect(await problem(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe(
      'not_an_image',
    );
    expect(await problem(png.subarray(0, 8))).toBe('not_an_image');
    expect(await problem(png.subarray(0, Math.floor(png.length / 2)))).toBe('not_an_image');
    expect(await problem(new Uint8Array())).toBe('not_an_image');
  });

  it('refuses too many bytes, and a small file that opens into a huge picture', async () => {
    expect(await problem(new Uint8Array(1024 * 1024 + 1))).toBe('too_big');
    const bomb = await block(5000, 5000, '#ffffff');
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(await problem(bomb)).toBe('not_an_image');
  });

  it('refuses a blank page, a plain dark one and a dot', async () => {
    expect(await problem(await block(300, 200, '#ffffff'))).toBe('blank');
    expect(await problem(await block(300, 200, '#111111'))).toBe('blank');
    const dot = await sharp(await block(300, 200, '#ffffff'))
      .composite([{ input: await block(4, 4, '#101018'), left: 50, top: 50 }])
      .png()
      .toBuffer();
    expect(await problem(dot)).toBe('blank');
  });
});
