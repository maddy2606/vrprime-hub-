/**
 * A short in-memory cache for heavy read-only loaders (graphite-spec 10.2). Each key holds the promise of one load and
 * when it started; a caller within `ttlMs` gets the same promise. A rejected load, or one answered with a Supabase
 * error, is dropped at once so the next caller tries again. At most 500 keys are kept (the oldest goes first). Keys start with the signed-in user's id (see
 * `forUser` in short-cache-user.ts) so one user never sees another's data.
 */
type Entry = { at: number; promise: Promise<unknown> };

const MAX_KEYS = 500;
const store = new Map<string, Entry>();

/**
 * A Supabase answer that carries an error (`{ data: null, error }`). The query builders resolve with it rather than
 * reject, so without this check a failed query (for example one the database cancelled for taking too long) would be
 * handed out again for the whole lifetime, and every "Try again" in that time would fail the same way.
 */
export function isErrorResult(value: unknown): boolean {
  return typeof value === "object" && value !== null && "error" in value && (value as { error: unknown }).error != null;
}

export function shortCache<T>(key: string, ttlMs: number, load: () => Promise<T>, now: () => number = Date.now): Promise<T> {
  const hit = store.get(key);
  const t = now();
  if (hit && t - hit.at < ttlMs) return hit.promise as Promise<T>;
  const promise = load();
  // Re-insert so the Map's order stays oldest first.
  store.delete(key);
  store.set(key, { at: t, promise });
  while (store.size > MAX_KEYS) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
  // A failed load, thrown or answered with an error, is dropped at once so the next caller tries again.
  const drop = () => {
    if (store.get(key)?.promise === promise) store.delete(key);
  };
  promise.then((value) => {
    if (isErrorResult(value)) drop();
  }, drop);
  return promise;
}

/** Forgets everything: called after a sync starts or a report is uploaded. */
export function clearShortCache(): void {
  store.clear();
}

/** How many keys are held (for tests). */
export function shortCacheSize(): number {
  return store.size;
}
