// Readiness (P0-13, architecture/08 section 7): can this API do its work now?
// It asks the database who we are and the file storage for any answer at all.
//
// The answer is kept for a few seconds and shared by everyone asking, so the
// route can't be used to load the database.

export type Check = () => Promise<void>;

export interface ReadinessOptions {
  readonly keepMs?: number;
  readonly timeoutMs?: number;
  readonly now?: () => number;
}

export function readiness(
  checks: readonly Check[],
  { keepMs = 5000, timeoutMs = 3000, now = Date.now }: ReadinessOptions = {},
): () => Promise<boolean> {
  let last: { readonly until: number; readonly ok: Promise<boolean> } | undefined;

  const ask = async (): Promise<boolean> => {
    let timer: NodeJS.Timeout | undefined;
    const tooLong = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error('readiness check timed out'));
      }, timeoutMs);
    });
    try {
      await Promise.race([Promise.all(checks.map((check) => check())), tooLong]);
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  return () => {
    if (!last || now() >= last.until) last = { until: now() + keepMs, ok: ask() };
    return last.ok;
  };
}
