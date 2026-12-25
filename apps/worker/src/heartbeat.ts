// Shows the platform that the worker is alive (P0-13, architecture/23 section 15).
//
// The worker has no port. After each pass over the outbox that worked it touches
// a file, and the container's health check looks at the file's age. A worker that
// hangs, or can't reach the database, stops touching it.
import { statSync, writeFileSync } from 'node:fs';

export const MAX_AGE_MS = 60_000;

export function touch(file: string): void {
  writeFileSync(file, '');
}

export function isAlive(file: string, now = Date.now()): boolean {
  try {
    return now - statSync(file).mtimeMs <= MAX_AGE_MS;
  } catch {
    return false;
  }
}
