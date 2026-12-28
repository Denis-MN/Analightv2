// The picture service and the API's side of it (SEC-C-62, REQ-ACC-19).
import { readFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import {
  pictureService,
  PictureServiceError,
  PictureRefusedError,
} from '../src/pictures/client.js';
import { pictureServer } from '../src/pictures/server.js';

const open: Server[] = [];
async function listen(server: Server): Promise<string> {
  open.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}
const pretend = (listener: RequestListener) => listen(createServer(listener));
afterEach(() => {
  for (const server of open.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});

const blank = (width: number, height: number, background = '#ffffff') =>
  sharp({ create: { width, height, channels: 3, background } })
    .png()
    .toBuffer();
/** A block of ink. Never a real signature (D-45). */
const drawing = async () =>
  sharp(await blank(400, 200))
    .composite([{ input: await blank(120, 40, '#101018'), left: 40, top: 40 }])
    .png()
    .toBuffer();
const outcome = (work: Promise<Uint8Array>) =>
  work.then(
    () => 'accepted',
    (e: unknown) =>
      e instanceof PictureRefusedError
        ? e.problem
        : e instanceof PictureServiceError
          ? 'service'
          : 'other',
  );

describe('the picture service', () => {
  it('cleans a picture, and says why it refuses one', async () => {
    const pictures = pictureService(await listen(pictureServer()));
    const m = await sharp(await pictures.cleanSignature(await drawing())).metadata();
    expect(m.format).toBe('png');
    expect(m.width).toBeLessThan(140);
    expect(await outcome(pictures.cleanSignature(await blank(300, 200)))).toBe('blank');
    expect(await outcome(pictures.cleanSignature(Buffer.from('<svg/>')))).toBe('not_an_image');
    expect(await outcome(pictures.cleanSignature(new Uint8Array(1_048_577)))).toBe('too_big');
  });

  it('cleans a logo at an address of its own, and accepts only what fits its box', async () => {
    const url = await listen(pictureServer());
    const wide = await sharp(await blank(900, 300))
      .composite([{ input: await blank(800, 100, '#2060a0'), left: 40, top: 40 }])
      .png()
      .toBuffer();
    const m = await sharp(await pictureService(url).cleanLogo(wide)).metadata();
    expect([m.format, m.width]).toEqual(['png', 600]);
    expect(await outcome(pictureService(url).cleanLogo(await drawing()))).toBe('too_small');
    for (const [answer, expected] of [
      [await blank(600, 240), 'accepted'],
      // Fine for a signature, too wide for a logo.
      [await blank(840, 200), 'service'],
      [Buffer.concat([await blank(600, 240), Buffer.alloc(150_000)]), 'service'],
    ] as const) {
      const pretended = await pretend((_request, response) => response.end(answer));
      expect(await outcome(pictureService(pretended).cleanLogo(wide))).toBe(expected);
    }
  });

  it('makes a request form a JPEG, and accepts only one that fits its box', async () => {
    const url = await listen(pictureServer());
    const jpeg = (width: number, height: number, progressive = false) =>
      blank(width, height).then((b) => sharp(b).jpeg({ progressive }).toBuffer());
    const page = await sharp(await blank(3000, 2400))
      .composite([{ input: await blank(800, 100, '#101018'), left: 40, top: 40 }])
      .jpeg()
      .toBuffer();
    const m = await sharp(await pictureService(url).cleanRequestForm(page)).metadata();
    expect([m.format, m.width, m.height]).toEqual(['jpeg', 2000, 1600]);
    for (const [answer, expected] of [
      [await jpeg(2000, 2000), 'accepted'],
      [await jpeg(600, 400, true), 'accepted'],
      [await jpeg(2001, 20), 'service'],
      [await blank(600, 400), 'service'],
      [Buffer.from([0xff, 0xd8, 0xff]), 'service'],
      [(await jpeg(600, 400)).subarray(0, 60), 'service'],
      // A part that claims no length must not hang the walk.
      [Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(200, Buffer.from([0xff, 0xe0, 0, 0]))]), 'service'], // prettier-ignore
    ] as const) {
      const pretended = await pretend((_request, response) => response.end(answer));
      expect(await outcome(pictureService(pretended).cleanRequestForm(page))).toBe(expected);
    }
  });

  it('has four addresses, and stops reading at 1 MB', async () => {
    const url = await listen(pictureServer());
    expect((await fetch(`${url}/health`)).status).toBe(204);
    for (const [method, page] of [
      ['GET', '/signature'],
      ['GET', '/logo'],
      ['GET', '/request-form'],
      ['GET', '/'],
      ['POST', '/health'],
    ]) {
      // prettier-ignore
      expect((await fetch(`${url}${page ?? ''}`, { method: method ?? '' })).status).toBe(404);
    }
    const big = await fetch(`${url}/signature`, {
      method: 'POST',
      body: new Uint8Array(1_048_577),
    });
    expect([big.status, await big.text()]).toEqual([422, 'too_big']);
  });

  it('cleans one at a time, turns the seventh away, and goes on after a fault', async () => {
    let running = 0;
    let most = 0;
    let first = true;
    let refused = 0;
    let open = (): void => undefined;
    // Nothing is finished until the queue has turned people away, however slow this machine is.
    const full = new Promise<void>((resolve) => {
      open = resolve;
    });
    const clean = async (bytes: Uint8Array): Promise<Uint8Array> => {
      running += 1;
      most = Math.max(most, running);
      await full;
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      if (first) {
        first = false;
        throw new Error('synthetic fault');
      }
      return bytes;
    };
    const url = await listen(pictureServer(clean));
    const send = async () => {
      const { status } = await fetch(`${url}/signature`, { method: 'POST', body: 'x' });
      if (status === 503 && (refused += 1) === 6) open();
      return status;
    };
    const all = await Promise.all(Array.from({ length: 12 }, send));
    expect(most).toBe(1);
    expect(all.filter((s) => s === 500)).toHaveLength(1);
    expect(all.filter((s) => s === 200)).toHaveLength(5);
    expect(all.filter((s) => s === 503)).toHaveLength(6);
    expect(await send()).toBe(200);
  });
});

describe('what the API accepts from it', () => {
  it('only a PNG that fits the box, and only words it knows', async () => {
    const good = await blank(100, 40);
    const cases: [number, Uint8Array | string, string][] = [
      [200, good, 'accepted'],
      [200, await blank(841, 40), 'service'],
      [200, await blank(100, 289), 'service'],
      [200, '<script>synthetic</script>', 'service'],
      [200, good.subarray(0, 20), 'service'],
      [200, '', 'service'],
      [422, 'blank', 'blank'],
      [422, 'something else', 'service'],
      [500, good, 'service'],
    ];
    for (const [status, body, expected] of cases) {
      const url = await pretend((_request, response) => response.writeHead(status).end(body));
      expect(await outcome(pictureService(url).cleanSignature(good)), `${String(status)} ${expected}`).toBe(expected); // prettier-ignore
    }
  });

  it('never follows it elsewhere, reads without end, or waits for ever', async () => {
    const good = await blank(100, 40);
    const target = await pretend((_request, response) => response.end(good));
    const away = await pretend((_q, r) => r.writeHead(307, { location: `${target}/` }).end());
    expect(await outcome(pictureService(away).cleanSignature(good))).toBe('service');
    const endless = await pretend((_q, response) => {
      const more = (): void => {
        while (!response.destroyed && response.write(Buffer.alloc(65_536)));
        response.once('drain', more);
      };
      more();
    });
    expect(await outcome(pictureService(endless).cleanSignature(good))).toBe('service');
    const silent = await pretend(() => undefined);
    expect(await outcome(pictureService(silent, 100).cleanSignature(good))).toBe('service');
    expect(await outcome(pictureService('http://127.0.0.1:1').cleanSignature(good))).toBe(
      'service',
    );
  });
});

it('the API never loads the image library', () => {
  const src = path.resolve(import.meta.dirname, '../src');
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const [, from = ''] of text.matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/g)) {
      expect(from, file).not.toBe('sharp');
      if (from.startsWith('.'))
        visit(path.resolve(path.dirname(file), from.replace(/\.js$/, '.ts')));
    }
  };
  visit(path.join(src, 'main.ts'));
  expect(seen.size).toBeGreaterThan(20);
  expect(seen).toContain(path.join(src, 'pictures/client.ts'));
  expect(seen).not.toContain(path.join(src, 'pictures/clean.ts'));
});
