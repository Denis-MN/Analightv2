// Remembers which lab was opened last, for the order of the lab picker (S-03).
// Only the lab's id, never on a shared computer (SEC-B-17).
const KEY = 'labflow.lastLab';

let openHere: string | null = null;
/** The lab this tab was in, on any computer. Memory only. */
export const labOpenHere = (): string | null => openHere;

export function readLastLab(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function rememberLab(labId: string, sharedComputer: boolean): void {
  openHere = labId;
  try {
    if (sharedComputer) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, labId);
  } catch {
    // Storage is blocked. The picker falls back to alphabetical order.
  }
}
