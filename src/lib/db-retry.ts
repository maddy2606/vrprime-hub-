// One more try when the database cancels a query for taking too long.
//
// The database is small (the free Nano size) and now and then stalls for a few seconds. Every query running then
// passes the 8-second limit and is cancelled (Postgres code 57014), and the page that asked shows "Could not load this
// screen", although the same query a moment later takes a fraction of a second. A cancelled statement is rolled back
// whole, so asking again is safe, even for a call that writes. The second try waits a moment first, so a stall that is
// still going when the first try is cancelled has time to pass.

/** Postgres "canceling statement due to statement timeout". */
export const STATEMENT_TIMEOUT = "57014";

/** True when the database answered that it cancelled the query for taking too long. */
export async function isStatementTimeout(res: Response): Promise<boolean> {
  if (res.ok) return false;
  try {
    const body = (await res.clone().json()) as { code?: unknown } | null;
    return body?.code === STATEMENT_TIMEOUT;
  } catch {
    return false;
  }
}

/** Only a body that can be sent again (none, or text) is retried; a stream can be read once. */
export function canResend(init?: RequestInit): boolean {
  return init?.body === undefined || init.body === null || typeof init.body === "string";
}

/**
 * Runs `call`; when the database cancelled the query for taking too long, waits `waitMs` (1.5 seconds unless told otherwise) and runs it once more.
 * Any other answer, good or bad, is returned as it is.
 */
export async function retryOnStatementTimeout(call: () => Promise<Response>, onRetry?: () => void, waitMs = 1500): Promise<Response> {
  const first = await call();
  if (!(await isStatementTimeout(first))) return first;
  onRetry?.();
  await new Promise((r) => setTimeout(r, waitMs));
  return call();
}
