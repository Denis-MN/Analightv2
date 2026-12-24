// Runs after `vite build`: the script needed for sign in and the dashboard stays
// at or under 250 KB gzip (architecture/07 section 9). Counts what index.html loads.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const LIMIT_KB = 250;
const dist = new URL('../apps/web/dist/', import.meta.url);
const html = readFileSync(new URL('index.html', dist), 'utf8');
const files = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]);
if (files.length === 0) throw new Error('No script found in dist/index.html');
const bytes = files.reduce((n, f) => n + gzipSync(readFileSync(new URL(f, dist))).length, 0);
const kb = Math.round(bytes / 1000);
process.stdout.write(`Initial script: ${String(kb)} KB gzip of ${String(LIMIT_KB)} KB\n`);
if (kb > LIMIT_KB) process.exit(1);
