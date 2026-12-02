import "server-only";
import { cache } from "react";
import { canResend, retryOnStatementTimeout } from "@/lib/db-retry";
import { createLimiter, runLimited, type Limiter } from "@/lib/limiter";

// How many database calls one page request runs at the same time. The database is small (the free Nano size): a page
// that fires a dozen queries at once makes them all compete for its memory and CPU. A page opts in with
// limitDbCalls(n) before it starts its loaders; every Supabase call made while rendering that request then waits for a
// free slot. Pages that do not opt in are unlimited, as before.

/** One limiter per request (React's request cache). Outside a render it is a fresh, unlimited one each time. */
const requestLimiter = cache((): Limiter => createLimiter());

/**
 * Caps this request's simultaneous database calls at `max`. On the dev server only, the header `x-db-cap` overrides
 * it (`0` = no cap), so the page can be timed with and without the cap side by side.
 */
export async function limitDbCalls(max: number): Promise<void> {
  let cap = max;
  if (process.env.NODE_ENV !== "production") {
    const { headers } = await import("next/headers");
    const override = (await headers()).get("x-db-cap");
    if (override !== null && /^\d+$/.test(override)) cap = Number(override) === 0 ? Number.POSITIVE_INFINITY : Number(override);
  }
  requestLimiter().max = cap;
}

/**
 * `fetch` for the Supabase client: each request to the database waits for a slot, and a query the database cancelled
 * for taking too long (it stalls now and then) is asked once more (src/lib/db-retry.ts).
 */
export const limitedFetch: typeof fetch = (input, init) =>
  runLimited(requestLimiter(), () =>
    canResend(init)
      ? retryOnStatementTimeout(
          () => fetch(input, init),
          () => console.warn("[db retry] statement timeout, asking once more:", dbPath(input)),
        )
      : fetch(input, init),
  );

/** The table or function a request is for, for the log (no query string, which can hold search text). */
function dbPath(input: Parameters<typeof fetch>[0]): string {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  try {
    return new URL(url).pathname.replace(/^\/rest\/v1/, "");
  } catch {
    return "?";
  }
}
