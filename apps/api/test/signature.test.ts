// Cleaning a signature (P1-01b, REQ-ACC-19) and a logo (P1-02c, REQ-SET-02). Every picture is drawn here:
// plain shapes, never a real signature (D-45).
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { cleanLogo, cleanRequestForm, cleanSignature } from '../src/pictures/clean.js';
import { LOGO_BOX, LOGO_OUT_BYTES, PictureRefusedError } from '../src/pictures/client.js';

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
const problem = async (bytes: Uint8Array, clean = cleanSignature): Promise<string> => {
  try {
    await clean(bytes);
    return 'accepted';
  } catch (error) {
    if (!(error instanceof PictureRefusedError)) throw error;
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

describe('cleanLogo()', () => {
  const colours = async (bytes: Uint8Array): Promise<Buffer> =>
    sharp(bytes).removeAlpha().raw().toBuffer();

  it('keeps the colours, cuts the empty edges and fits the box, with no metadata', async () => {
    const bytes = await sharp(await block(1500, 900, '#ffffff'))
      .composite([
        { input: await block(1000, 250, '#2060a0'), left: 100, top: 300 },
        { input: await block(200, 250, '#f0c020'), left: 1100, top: 300 },
      ])
      .withExif({ IFD0: { Copyright: 'synthetic-tag' } })
      .png()
      .toBuffer();
    const out = Buffer.from(await cleanLogo(bytes));
    const m = await sharp(out).metadata();
    expect([m.format, m.width, m.height, m.hasAlpha]).toEqual(['png', 600, 125, false]);
    expect(out.includes('synthetic-tag')).toBe(false);
    const raw = await colours(out);
    const at = (x: number): number[] => [...raw.subarray((60 * 600 + x) * 3, (60 * 600 + x) * 3 + 3)]; // prettier-ignore
    for (const [x, colour] of [
      [50, [0x20, 0x60, 0xa0]],
      [570, [0xf0, 0xc0, 0x20]],
    ] as const) {
      // prettier-ignore
      for (const [i, c] of colour.entries()) expect(Math.abs((at(x)[i] ?? 0) - c)).toBeLessThan(6);
    }
  });

  it('stays light even when it is a noisy photo (REQ-REP-05)', async () => {
    const noise = await sharp({
      create: {
        width: 700,
        height: 280,
        channels: 3,
        background: '#808080',
        noise: { type: 'gaussian', mean: 128, sigma: 60 },
      },
    })
      .jpeg({ quality: 90 })
      .toBuffer();
    const out = await cleanLogo(noise);
    expect(out.length).toBeLessThan(LOGO_OUT_BYTES);
    const m = await sharp(out).metadata();
    expect([m.width, m.height]).toEqual([LOGO_BOX.width, LOGO_BOX.height]);
  });

  it('wants 600 pixels across, the right way up, and something to see on white', async () => {
    expect(await problem(await block(600, 100, '#101018'), cleanLogo)).toBe('blank');
    const mark = async (width: number, height: number, orientation = 1) =>
      sharp(await block(width, height, '#ffffff'))
        .composite([{ input: await block(100, 40, '#101018'), left: 20, top: 20 }])
        .withMetadata({ orientation })
        .jpeg()
        .toBuffer();
    expect(await problem(await mark(600, 100), cleanLogo)).toBe('accepted');
    expect(await problem(await mark(599, 700), cleanLogo)).toBe('too_small');
    // Stored sideways: 700 across once it is upright.
    expect(await problem(await mark(200, 700, 6), cleanLogo)).toBe('accepted');
    expect(await problem(await mark(700, 200, 6), cleanLogo)).toBe('too_small');
    expect(await problem(await block(700, 200, '#fffef8'), cleanLogo)).toBe('blank');
    expect(await problem(Buffer.from('<svg/>'), cleanLogo)).toBe('not_an_image');
    expect(await problem(new Uint8Array(1_048_577), cleanLogo)).toBe('too_big');
  });
});

describe('cleanRequestForm()', () => {
  const page = async (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: '#ffffff' } })
      .composite([{ input: await block(100, 20, '#101018'), left: 10, top: 10 }])
      .withExif({ IFD0: { Copyright: 'synthetic-secret' } })
      .jpeg()
      .toBuffer();

  it('keeps the whole page, the right way up, and nothing that was hidden in it', async () => {
    const sent = await page(1000, 700);
    expect(sent.includes('synthetic-secret')).toBe(true);
    const out = Buffer.from(await cleanRequestForm(sent));
    const m = await sharp(out).metadata();
    expect([m.format, m.width, m.height, m.exif]).toEqual(['jpeg', 1000, 700, undefined]);
    expect(out.includes('synthetic-secret')).toBe(false);
    const sideways = await sharp(await page(1000, 700)).withMetadata({ orientation: 6 }).toBuffer(); // prettier-ignore
    const turned = await sharp(await cleanRequestForm(sideways)).metadata();
    expect([turned.width, turned.height]).toEqual([700, 1000]);
  });

  it('says why it refuses one', async () => {
    expect(await problem(await page(399, 700), cleanRequestForm)).toBe('too_small');
    expect(await problem(await block(700, 700, '#ffffff'), cleanRequestForm)).toBe('blank');
    expect(await problem(Buffer.from('%PDF-1.7 synthetic'), cleanRequestForm)).toBe('not_an_image');
    expect(await problem(new Uint8Array(1_048_577), cleanRequestForm)).toBe('too_big');
  });
});
