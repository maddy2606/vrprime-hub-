import { ClaimsTab } from "@/components/flipkart/claims-tab";
import { ListingCheckTab } from "@/components/flipkart/listing-check-tab";
import { ForecastTab } from "@/components/flipkart/forecast-tab";
import { MastersTab } from "@/components/flipkart/masters-tab";
import { OverfillTab } from "@/components/flipkart/overfill-tab";
import { HealthTab } from "@/components/flipkart/health-tab";
import { NeedsAction } from "@/components/flipkart/needs-action";
import { OrdersTab } from "@/components/flipkart/orders-tab";
import { PricesTab } from "@/components/flipkart/prices-tab";
import { ReturnsTab } from "@/components/flipkart/returns-tab";
import { StockoutsTab } from "@/components/flipkart/stockouts-tab";
import { StockDesk } from "@/components/stock/stock-desk";
import { SyncBar } from "@/components/stock/sync-bar";
import { EmptyState } from "@/components/ui";
import { buildNeedsAction } from "@/lib/flipkart-analysis";
import { readForecast, WINDOWS } from "@/lib/forecast";
import { inventoryByProduct } from "@/lib/inventory-report";
import { defaultQuery, INITIAL_PAGE_SIZE, ordersQuerySchema, readCards, type OrdersQuery } from "@/lib/orders-view";
import { defaultReturnsQuery, RETURNS_INITIAL_PAGE_SIZE } from "@/lib/returns-view";
import { stockChanges } from "@/lib/stock-changes";
import { defaultStockQuery, STOCK_INITIAL_PAGE_SIZE, stockQuerySchema } from "@/lib/stock-view";
import { formatDate, todayIST } from "@/lib/format";
import { SELLER_HUB } from "@/lib/seller-hub";
import { isViewKey } from "@/lib/stock-views";
import { createClient } from "@/lib/supabase/server";
import { limitDbCalls } from "@/server/db-limit";
import { loadFlags } from "@/server/money-data";
import { isMoneyEnabled } from "@/server/money-flag";
import type { SessionUser } from "@/lib/types";
import {
  canSeePrices,
  canSyncOrders,
  latestSnapshotDate,
  loadCover,
  loadEmpties,
  loadNewInactive,
  loadFlipkartSettings,
  loadHealthRows,
  loadInTransit,
  loadListingsNotFound,
  loadListingTitles,
  loadInventory,
  loadMasterData,
  masterKits,
  loadOrderSyncState,
  loadPriceRows,
  loadReturnRateRows,
  loadReturnRates,
  masterRows,
  returnRatesFrom,
  warehousesFor,
} from "@/server/flipkart-data";
import { loadOrderCounts, loadOrdersView, pickWarehouseOf } from "@/server/orders-view";
import { loadListingCheck } from "@/server/listing-check";
import { loadReturnsToClaim } from "@/server/return-claims";
import { loadReturnsPage, loadReturnsSummary } from "@/server/returns-view";
import { loadStockPage } from "@/server/stock-data";
import { loadStockDesk } from "@/server/stock-view";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Search = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

// --- Needs action --------------------------------------------------------------------------------------------

export async function NeedsPanel({ user }: { user: SessionUser }) {
  // At most 4 database calls at once (src/server/db-limit.ts).
  await limitDbCalls(4);
  const supabase = await createClient();
  const staff = canSeePrices(user);
  const now = new Date();
  const today = todayIST(now);

  // Everything here is a small answer from the database (counts, a short list, a few SKUs), all asked at once: each
  // part starts as soon as what it needs is in (prices wait for the settings and snapshot day, nothing waits for the
  // order counts), and the return rates are read alongside the cover, which only labels them.
  const settingsP = loadFlipkartSettings(supabase);
  const snapshotP = latestSnapshotDate(supabase);
  const coverP = loadCover(supabase);
  const [settings, snapshotDate, warehouses, counts, cover, priceRows, newInactive, listingsNotFound, returns, moneyFlags] = await Promise.all([
    settingsP,
    snapshotP,
    warehousesFor(user),
    loadOrderCounts(supabase),
    coverP,
    staff ? Promise.all([snapshotP, settingsP]).then(([day, s]) => (day ? loadPriceRows(supabase, day, s, false) : [])) : Promise.resolve([]),
    staff ? settingsP.then((s) => loadNewInactive(supabase, today, s.newInactiveDays)) : Promise.resolve([]),
    staff ? loadListingsNotFound(supabase, now) : Promise.resolve([]),
    Promise.all([loadReturnRateRows(supabase), settingsP, coverP]).then(([rows, s, c]) => returnRatesFrom(rows, s, today, c.coverageFrom)),
    // Owner only: the database refuses everyone else, and nothing is asked for them.
    user.role === "owner" ? isMoneyEnabled().then((on) => (on ? loadFlags(supabase as never) : null)) : Promise.resolve(null),
  ]);

  const cards = readCards(counts, warehouses);
  const sections = buildNeedsAction(
    { now, staff, warehouses, cards, settings, priceRows, returnRates: returns.rates, covers: cover.covers, newInactive, listingsNotFound,
      money: moneyFlags
        ? { lowMarginPercent: moneyFlags.low_margin_percent, negative: moneyFlags.negative, low: moneyFlags.low, unpaid: moneyFlags.unpaid, costMissing: moneyFlags.cost_missing, latest: moneyFlags.latest }
        : null,
    },
    { sellerHubOrders: SELLER_HUB.orders, sellerHubListings: SELLER_HUB.listings },
  );

  const notes: string[] = [];
  if (!snapshotDate) notes.push("Stock has not been read from Flipkart yet, so stock warnings are not shown. Run a sync on the Stock tab.");
  if (cover.state.state === "collecting") {
    notes.push(`Running out soon: collecting data${cover.state.readyOn ? `, ready on ${formatDate(cover.state.readyOn, today)}` : ""}. It needs 7 days of stock history or of shipped orders.`);
  }
  if (!returns.historyReady) notes.push("High return rate: needs 30 days of shipped orders. They are being loaded at night; the rate appears once they are in.");
  if (cards.every((c) => c.active + c.upcoming + c.processing === 0)) notes.push("No pending orders are saved yet. Orders are read from Flipkart every 30 minutes from 7 AM to 10 PM.");

  return <NeedsAction sections={sections} notes={notes} asOf={{ stock: snapshotDate, today }} />;
}

// --- Orders ----------------------------------------------------------------------------------------------------

export async function OrdersPanel({ user, sp }: { user: SessionUser; sp: Search }) {
  const supabase = await createClient();
  const canSync = canSyncOrders(user);
  const now = new Date();
  const today = todayIST(now);

  const wh = one(sp.wh);
  const view = one(sp.view);
  const status = one(sp.status);
  const asked = ordersQuerySchema.safeParse({ ...defaultQuery("sku"), view: view === "list" || view === "cancelled" ? view : "sku", status: status || "active", wh: UUID.test(wh) ? wh : "" });
  const query: OrdersQuery = asked.success ? defaultQuery(asked.data.view, { status: asked.data.status, wh: asked.data.wh, q: one(sp.q).slice(0, 100) }) : defaultQuery("sku");

  // The cards and the first page of the list the address asks for are read together; only the pick list has to
  // wait for the cards (it opens on the first warehouse that has something to pack).
  const [counts, state, warehouses, inTransit] = await Promise.all([loadOrderCounts(supabase), loadOrderSyncState(supabase, canSync), warehousesFor(user), loadInTransit(supabase)]);
  const cards = readCards(counts, warehouses, inTransit);
  const initialData = await loadOrdersView(supabase, query, pickWarehouseOf(query.wh, cards, warehouses), INITIAL_PAGE_SIZE);
  return <OrdersTab cards={cards} warehouses={warehouses} state={state} canSync={canSync} today={today} nowIso={now.toISOString()} initialQuery={query} initialData={initialData} />;
}

// --- Stock -----------------------------------------------------------------------------------------------------

export async function StockPanel({ user, sp }: { user: SessionUser; sp: Search }) {
  const canSync = canSyncOrders(user);
  const view = one(sp.view);
  const wh = one(sp.wh);
  const asked = stockQuerySchema.safeParse({
    ...defaultStockQuery(isViewKey(view) ? view : "low"),
    wh: UUID.test(wh) ? wh : "",
    hide: one(sp.hide) === "1",
    q: one(sp.q).slice(0, 100),
  });
  let query = asked.success ? asked.data : defaultStockQuery("low");
  // One warehouse picked shows its two problem lists: out of stock there, and low there.
  if (query.wh && query.view !== "low" && query.view !== "out") query = defaultStockQuery("out", { wh: query.wh, hide: query.hide, q: query.q });
  const desk = await loadStockDesk(user, query, STOCK_INITIAL_PAGE_SIZE);

  if (desk.kind === "empty") {
    return (
      <>
        <SyncBar latest={desk.page.latest} lastDone={null} snapshotDate={null} previousDate={null} canSync={canSync} />
        <EmptyState
          title="No stock numbers yet"
          body={
            canSync
              ? "Press Sync now to read stock from Flipkart. This needs FLIPKART_APP_ID and FLIPKART_APP_SECRET to be set in Supabase (Edge Functions > Secrets). After that it syncs by itself every day at 8:00 AM."
              : "Stock has not been synced from Flipkart yet. An owner or an admin needs to run the first sync."
          }
        />
      </>
    );
  }

  return (
    <StockDesk
      meta={desk.meta}
      initialQuery={query}
      initialData={desk.view}
      latest={desk.page.latest}
      lastDone={desk.page.lastDone}
      canSync={canSync}
      cover={{ state: desk.cover.state, limit: desk.coverLimit, warehouseNames: Object.fromEntries(desk.meta.warehouses.map((w) => [w.id, w.name])) }}
    />
  );
}

// --- Stock-outs ------------------------------------------------------------------------------------------------

export async function StockoutsPanel({ user }: { user: SessionUser }) {
  // The same two reads as the Stock tab (row level security decides the warehouses); only what changed is sent on.
  const page = await loadStockPage(user, canSyncOrders(user));
  if (page.kind === "empty") {
    return <EmptyState title="No stock numbers yet" body="Stock-outs come from the daily Flipkart stock read. Once the Stock tab has two days of reads, they show here." />;
  }
  const { data } = page;
  return <StockoutsTab rows={stockChanges(data)} warehouses={data.warehouses} snapshotDate={data.snapshotDate} previousDate={data.previousDate} today={data.today} />;
}

// --- Returns ---------------------------------------------------------------------------------------------------

export async function ReturnsPanel({ user }: { user: SessionUser }) {
  const supabase = await createClient();
  const canSync = canSyncOrders(user);
  const today = todayIST();
  const settings = await loadFlipkartSettings(supabase);
  const query = defaultReturnsQuery();
  const [page, summary, rates, state, warehouses] = await Promise.all([
    loadReturnsPage(supabase, query, RETURNS_INITIAL_PAGE_SIZE),
    loadReturnsSummary(supabase, ""),
    loadReturnRates(supabase, settings, today),
    loadOrderSyncState(supabase, canSync),
    warehousesFor(user),
  ]);
  return (
    <ReturnsTab
      initialPage={page}
      initialSummary={summary}
      rates={rates.rates}
      historyReady={rates.historyReady}
      rateLimit={settings.returnRatePercent}
      warehouses={warehouses}
      state={state}
      canSync={canSync}
      today={today}
    />
  );
}

// --- Returns to claim (graphite-spec 12.2) ---------------------------------------------------------------------

export async function ClaimsPanel({ user }: { user: SessionUser }) {
  const today = todayIST();
  const [data, warehouses] = await Promise.all([loadReturnsToClaim(today), warehousesFor(user)]);
  return <ClaimsTab rows={data.rows} checkedThisWeek={data.checkedThisWeek} ready={data.ready} warehouses={warehouses} today={today} />;
}

// --- Listing check (graphite-spec 12.3) --------------------------------------------------------------------------

export async function ListingCheckPanel({ user }: { user: SessionUser }) {
  if (user.role !== "owner" && user.role !== "admin") return <EmptyState title="Not available" body="The Listing check is for the owner and admins." />;
  const d = await loadListingCheck();
  return <ListingCheckTab rows={d.rows} checkedOn={d.checkedOn} ready={d.ready} today={todayIST()} />;
}

// --- Prices and listing health ----------------------------------------------------------------------------------

export async function PricesPanel() {
  const supabase = await createClient();
  const [settings, snapshotDate] = await Promise.all([loadFlipkartSettings(supabase), latestSnapshotDate(supabase)]);
  if (!snapshotDate) {
    return <EmptyState title="No prices yet" body="Prices are read with the stock sync. Run a sync on the Stock tab first." />;
  }
  const rows = await loadPriceRows(supabase, snapshotDate, settings, true);
  return <PricesTab rows={rows} today={todayIST()} dropLimit={settings.priceDropPercent} snapshotDate={snapshotDate} />;
}

export async function HealthPanel() {
  const supabase = await createClient();
  const settings = await loadFlipkartSettings(supabase);
  const { rows, total, taxUnread } = await loadHealthRows(supabase, settings);
  if (total === 0) return <EmptyState title="No listings yet" body="Listings are read with the stock sync. Run a sync on the Stock tab first." />;
  return <HealthTab rows={rows} total={total} taxUnread={taxUnread} slaLimit={settings.dispatchSlaDays} />;
}

// --- Forecasting -------------------------------------------------------------------------------------------------

export async function ForecastPanel({ user, sp }: { user: SessionUser; sp: Search }) {
  const supabase = await createClient();
  const asked = Number(one(sp.days));
  const days = (WINDOWS as readonly number[]).includes(asked) ? asked : 30;
  // Row level security gives a warehouse user only their own warehouses' orders and stock.
  const [{ data, error }, warehouses, masters, inventory] = await Promise.all([
    supabase.rpc("flipkart_forecast", { p_days: days }),
    warehousesFor(user),
    loadMasterData(supabase),
    loadInventory(supabase),
  ]);
  const parsed = error ? null : readForecast(data);
  // Stock comes from the VR Prime inventory report, per master product (by code, else name).
  const { byProduct, unmatched } = inventoryByProduct(inventory.stock, masters.products);
  const stock = [...byProduct].flatMap(([product, per]) => [...per].map(([wid, pieces]) => ({ product, wid, pieces })));
  if (!parsed) return <EmptyState title="The forecast could not be loaded" body="Reload the page. If it keeps happening, tell the developer." />;
  return (
    <ForecastTab
      meta={parsed.meta}
      raw={parsed.raw}
      warehouses={warehouses}
      window={days}
      masters={masterRows(masters)}
      removed={masters.removed}
      kits={masterKits(masters)}
      inventory={stock}
      inventoryUpload={inventory.upload}
      inventorySync={inventory.sync}
      unmatched={unmatched}
      canUpload={user.role === "owner" || user.role === "admin"}
      allLabel={user.role === "warehouse" ? "All my warehouses" : "All warehouses"}
    />
  );
}

// --- Master SKUs ------------------------------------------------------------------------------------------------

export async function MastersPanel({ user }: { user: SessionUser }) {
  if (user.role !== "owner" && user.role !== "admin") return <EmptyState title="Not available" body="Master SKUs are for the owner and admins." />;
  const supabase = await createClient();
  const [data, listings, forecast] = await Promise.all([loadMasterData(supabase), loadListingTitles(supabase), supabase.rpc("flipkart_forecast", { p_days: 14 })]);
  const sold: Record<string, number> = {};
  for (const r of readForecast(forecast.error ? null : forecast.data)?.raw ?? []) sold[r.sku] = (sold[r.sku] ?? 0) + r.disp;
  return <MastersTab products={data.products} links={data.links} removed={data.removed} listings={listings} sold={sold} canReplace={user.role === "owner"} />;
}

// --- Overfill Orders ----------------------------------------------------------------------------------------------

export async function OverfillPanel({ user }: { user: SessionUser }) {
  const supabase = await createClient();
  const [empties, warehouses] = await Promise.all([loadEmpties(supabase), warehousesFor(user)]);
  const skus = [...new Set(empties.map((e) => e.sku))];
  const titles = new Map<string, string | null>();
  if (skus.length) {
    const { data } = await supabase.from("stock_listings").select("sku, title").eq("platform", "flipkart").in("sku", skus);
    for (const r of data ?? []) titles.set(r.sku, r.title);
  }
  return <OverfillTab rows={empties.map((e) => ({ ...e, title: titles.get(e.sku) ?? null }))} warehouses={warehouses} />;
}
