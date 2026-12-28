// The picture service (SEC-C-62). It opens pictures from people with a native
// library, so it runs in a container of its own: no secrets, no database, no
// storage, no way out. Only the API can reach it. A child process of the API
// would not do: it could read the API's secrets from /proc.
//
//   POST /signature   the picture's bytes in, a clean PNG out, or 422 and a word
//   POST /logo        the same for a lab's logo
//   POST /request-form  a photo of a paper request in, a clean JPEG out
//   GET  /health      204
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { LOGO_MAX_BYTES, REQUEST_FORM_MAX_BYTES, SIGNATURE_MAX_BYTES } from '@labflow/contracts';
import { cleanLogo, cleanRequestForm, cleanSignature } from './clean.js';
import { PictureRefusedError } from './client.js';

/** One at a time, so memory has a ceiling. Six of the biggest take under 8 s, and the API waits 10. */
const MAX_WAITING = 6;

const MAX_BYTES = Math.max(SIGNATURE_MAX_BYTES, LOGO_MAX_BYTES, REQUEST_FORM_MAX_BYTES);

async function read(request: IncomingMessage): Promise<Buffer | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_BYTES) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

type Clean = (bytes: Uint8Array) => Promise<Uint8Array>;

export function pictureServer(
  signature: Clean = cleanSignature,
  logo: Clean = cleanLogo,
  requestForm: Clean = cleanRequestForm,
): Server {
  const cleanerFor = ({ method, url }: IncomingMessage): Clean | null => {
    if (method !== 'POST') return null;
    if (url === '/signature') return signature;
    if (url === '/request-form') return requestForm;
    return url === '/logo' ? logo : null;
  };
  let waiting = 0;
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = last.then(work);
    last = mine.catch(() => undefined);
    return mine;
  };

  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const send = (status: number, body: Uint8Array | string = ''): void => {
      // Nothing is kept open: the next picture gets its own connection.
      response.writeHead(status, { connection: 'close' }).end(body);
    };
    if (request.method === 'GET' && request.url === '/health') {
      send(204);
      return;
    }
    const clean = cleanerFor(request);
    if (!clean) {
      send(404);
      return;
    }
    if (waiting >= MAX_WAITING) {
      send(503);
      return;
    }
    waiting += 1;
    try {
      const bytes = await read(request);
      if (!bytes) {
        send(422, 'too_big');
        return;
      }
      send(200, await inTurn(() => clean(bytes)));
    } catch (error) {
      if (error instanceof PictureRefusedError) send(422, error.problem);
      else send(500);
    } finally {
      waiting -= 1;
    }
  };

  const server = createServer((request, response) => {
    answer(request, response).catch(() => {
      response.destroy();
    });
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5000;
  return server;
}
