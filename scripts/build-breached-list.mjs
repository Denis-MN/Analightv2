// Builds apps/api/assets/breached-passwords.bin (P0-09, SEC-C-33, REQ-ACC-12).
//
//   node scripts/build-breached-list.mjs <path to Pwdb_top-1000000.txt>
//
// Input: one password a line, most common first. Keeps the first 100,000 that
// pass our length rule (10 or more), lower case, no repeats. Output: the first
// 8 bytes of each SHA-1, sorted. No readable password is stored, since leaked
// lists can hold personal details and this repo is public (D-73).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const KEEP = 100_000;
const input = process.argv[2];
if (!input) throw new Error('Give the path of the password list');

const seen = new Set();
for (const line of readFileSync(input, 'utf8').split(/\r?\n/)) {
  const password = line.toLowerCase();
  if ([...password].length >= 10) seen.add(password);
  if (seen.size === KEEP) break;
}
if (seen.size < KEEP) throw new Error(`Only ${String(seen.size)} usable passwords`);

const hashes = [...seen]
  .map((p) => createHash('sha1').update(p, 'utf8').digest().subarray(0, 8))
  .sort(Buffer.compare);
writeFileSync(
  new URL('../apps/api/assets/breached-passwords.bin', import.meta.url),
  Buffer.concat(hashes),
);
process.stdout.write(`${String(hashes.length)} hashes written\n`);
