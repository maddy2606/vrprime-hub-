import { canManage, getActiveUser } from "@/lib/auth";
import { todayIST } from "@/lib/format";
import { logError } from "@/lib/redact";
import { createClient } from "@/lib/supabase/server";

/**
 * Star ratings for the Ads Desk's "Start ads" list. Flipkart answers the owner's own browser and mostly not the site's
 * server, so the scheduled ads sync reads each listing's page in Chrome and saves what it found here.
 *
 *   GET   the listings to read (stock in at least 3 warehouses): {"ok": true, "listings": [{"sku", "url"}]}
 *   POST  {"ratings": [{"sku": "RAT100-3", "rating": 4.6, "ratings": 1279}]} saves them as read today (India date)
 *
 * Owner and admin, and only from this site's own pages.
 */

// The functions are newer than the generated types.
type Loose = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string } | null }> };
const NO_STORE = { "Cache-Control": "no-store" };

async function staffDb(request: Request): Promise<{ db: Loose } | { res: Response }> {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return { res: Response.json({ ok: false, text: "Not allowed." }, { status: 403 }) };
  const user = await getActiveUser();
  if (!user) return { res: Response.json({ ok: false, text: "Sign in again." }, { status: 401 }) };
  if (!canManage(user)) return { res: Response.json({ ok: false, text: "Only the owner or an admin can do this." }, { status: 403 }) };
  return { db: (await createClient()) as unknown as Loose };
}

export async function GET(request: Request) {
  const s = await staffDb(request);
  if ("res" in s) return s.res;
  const { data, error } = await s.db.rpc("ads_start_candidates", {});
  if (error) {
    logError("read the listings to rate", error);
    return Response.json({ ok: false, text: "Could not read the listings. Try again." }, { status: 500 });
  }
  const rows = Array.isArray((data as { rows?: unknown } | null)?.rows) ? ((data as { rows: unknown[][] }).rows) : [];
  // Ratings are read for listings with stock in at least 3 warehouses: the ready ones and the ones that could soon be.
  // A listing empty in more than that is far from ads whatever its rating, and each page read is over a megabyte.
  const listings = rows.flatMap((r) => (typeof r[2] === "string" && r[2].startsWith("https://www.flipkart.com/") && (r[8] == null || Number(r[8]) >= 3) ? [{ sku: String(r[0]), url: r[2] }] : []));
  return Response.json({ ok: true, listings }, { headers: NO_STORE });
}

export async function POST(request: Request) {
  const s = await staffDb(request);
  if ("res" in s) return s.res;
  const body = (await request.json().catch(() => null)) as { ratings?: unknown } | null;
  if (!Array.isArray(body?.ratings)) return Response.json({ ok: false, text: "No ratings were sent." }, { status: 400 });
  const rows = (body.ratings as unknown[]).slice(0, 2000).flatMap((x) => {
    const r = (x ?? {}) as { sku?: unknown; rating?: unknown; ratings?: unknown };
    if (typeof r.sku !== "string" || !r.sku || r.sku.length > 60) return [];
    if (typeof r.rating !== "number" || !Number.isFinite(r.rating) || r.rating < 0 || r.rating > 5) return [];
    const n = typeof r.ratings === "number" && Number.isInteger(r.ratings) && r.ratings >= 0 && r.ratings < 100_000_000 ? r.ratings : 0;
    return [{ sku: r.sku, rating: Math.round(r.rating * 10) / 10, ratings: n }];
  });
  if (!rows.length) return Response.json({ ok: false, text: "None of the ratings could be read." }, { status: 400 });
  const { data, error } = await s.db.rpc("ads_save_ratings", { p_day: todayIST(), p_rows: rows });
  if (error) {
    logError("save the listing ratings", error);
    return Response.json({ ok: false, text: "Could not save the ratings. Try again." }, { status: 500 });
  }
  return Response.json({ ok: true, saved: Number(data) || 0, text: `Saved ${Number(data) || 0} ratings` }, { headers: NO_STORE });
}
