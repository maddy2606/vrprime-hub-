// A tiny concurrency limiter: at most `max` calls run at once; the rest wait their turn, first come first served.
// Used per page request for database calls (src/server/db-limit.ts).

export type Limiter = { max: number; active: number; waiting: (() => void)[] };

export function createLimiter(max = Number.POSITIVE_INFINITY): Limiter {
  return { max, active: 0, waiting: [] };
}

/** A finished call hands its slot straight to the next waiting one, so the cap is never passed. */
function release(l: Limiter): void {
  const next = l.waiting.shift();
  if (next) next();
  else l.active -= 1;
}

/** Runs `call` once the limiter has a free slot. */
export async function runLimited<T>(l: Limiter, call: () => Promise<T>): Promise<T> {
  if (l.active >= l.max) await new Promise<void>((resolve) => l.waiting.push(resolve));
  else l.active += 1;
  try {
    return await call();
  } finally {
    release(l);
  }
}
