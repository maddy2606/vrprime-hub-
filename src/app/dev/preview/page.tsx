import Link from "next/link";
import { notFound } from "next/navigation";
import { ClaimsTab } from "@/components/flipkart/claims-tab";
import { fakeClaimRows } from "@/lib/dev-fixtures-claims";
import { ListingCheckTab } from "@/components/flipkart/listing-check-tab";
import { fakeCheckRows } from "@/lib/dev-fixtures-listing";
import { ClosingReport } from "@/components/reports/closing-report";
import { fakeClosingRows } from "@/lib/dev-fixtures-closing";
import { BusinessFrame } from "@/components/business/business-board";
import { DeadTab } from "@/components/business/dead-tab";
import { TargetsTab } from "@/components/business/targets-tab";
import { WeekTab } from "@/components/business/week-tab";
import { businessWeekStart, weekDays, weekSentence } from "@/lib/business";
import { fakeBusinessWeek, fakeDeadRows } from "@/lib/dev-fixtures-business";
import { UsersAdmin, type AdminUser } from "@/components/admin/users-admin";
import { AppShell } from "@/components/app-shell";
import { ChangePasswordForm } from "@/components/auth/auth-forms";
import { Filters } from "@/components/posts/filters";
import { MyWork } from "@/components/posts/my-work";
import { PostGrid, WorkSwitch } from "@/components/posts/post-card";
import { PostForm } from "@/components/posts/post-form";
import { PostView } from "@/components/posts/post-view";
import { SettingsForm } from "@/components/admin/settings-form";
import { ForecastTab } from "@/components/flipkart/forecast-tab";
import { MastersTab } from "@/components/flipkart/masters-tab";
import { HealthTab } from "@/components/flipkart/health-tab";
import { NeedsAction } from "@/components/flipkart/needs-action";
import { OrdersTab } from "@/components/flipkart/orders-tab";
import { OverfillTab } from "@/components/flipkart/overfill-tab";
import { PricesTab } from "@/components/flipkart/prices-tab";
import { ReturnsTab } from "@/components/flipkart/returns-tab";
import { StockoutsTab } from "@/components/flipkart/stockouts-tab";
import { ReviewTracker } from "@/components/reviews/review-tracker";
import { fakeReviews } from "@/lib/dev-fixtures-trackers";
import { TabBar, tabsFor } from "@/components/flipkart/tab-bar";
import { CommandDeck } from "@/components/deck/sections";
import { DashboardBoard } from "@/components/dashboard/board";
import { PnlBoard } from "@/components/pnl/pnl-board";
import { fakeDashboard, fakePnl } from "@/lib/dev-fixtures-pnl";
import { fakeDeck } from "@/lib/dev-fixtures-deck";
import { fakeTeam } from "@/lib/dev-fixtures-team";
import { TeamBoard } from "@/components/team/board";
import { AdsDesk } from "@/components/ads/ads-desk";
import { fakeAdsDesk, fakeAdsStart } from "@/lib/dev-fixtures-ads-desk";
import { ExpensesBoard } from "@/components/expenses/expenses-board";
import { FAKE_BUDGET_PLAN, FAKE_EXPENSE_MONTHS, FAKE_EXPENSES, FAKE_LOCKED, FAKE_WHATSAPP } from "@/lib/dev-fixtures-expenses";
import { StockDesk } from "@/components/stock/stock-desk";
import { SyncBar } from "@/components/stock/sync-bar";
import { MarkAllReadButton, NotificationList } from "@/components/notifications/notification-list";
import { PushSettings } from "@/components/notifications/push-settings";
import { TicketCard, type TicketPost } from "@/components/tickets/ticket-card";
import { TicketFilters } from "@/components/tickets/ticket-filters";
import { LinkedPostCard, TicketForm } from "@/components/tickets/ticket-form";
import { buttonClass, CardLoader, LiveLogo, Loader, Num, PageTitle } from "@/components/ui";
import { Logo } from "@/components/icons";
import { buildLookups } from "@/lib/data";
import {
  FAKE_ALERTS,
  FAKE_COMMENTS,
  FAKE_EVENTS,
  FAKE_NOTIFICATIONS,
  FAKE_PEOPLE,
  FAKE_POSTS,
  FAKE_SYNC,
  FAKE_TICKETS,
  FAKE_WAREHOUSES,
} from "@/lib/dev-fixtures";
import {
  fakeCards,
  fakeHealthRows,
  fakeNeedsAction,
  fakeOrdersView,
  fakeOrderSync,
  fakePriceRows,
  fakeReturnRates,
  fakeReturnsPage,
} from "@/lib/dev-fixtures-flipkart";
import { addDays, formatINR, todayIST } from "@/lib/format";
import { defaultQuery, type OrderView, type StatusFilter } from "@/lib/orders-view";
import { EMPTY_POST } from "@/lib/post-options";
import type { DeskListing } from "@/lib/stock-analysis";
import { stockChanges } from "@/lib/stock-changes";
import { buildStockView, defaultStockQuery, stockMeta } from "@/lib/stock-view";
import { isViewKey } from "@/lib/stock-views";
import { emptyTicket } from "@/lib/ticket-options";
import { POST_TYPES, type PostType } from "@/lib/types";

const PREVIEW_SYNCED = new Date(Date.now() - 42_000).toISOString();

// Local-only screen for checking layout (360px, dark mode) with fake data,
// without touching the real database. It does not exist in production.
const VIEWS = [
  "deck",
  "deckclear",
  "dashboard",
  "business",
  "btargets",
  "bdead",
  "mywork",
  "listings",
  "empty",
  "all",
  "post",
  "done",
  "new",
  "tickets",
  "ticket",
  "newticket",
  "notifications",
  "stock",
  "stockempty",
  "stockrunning",
  "fneeds",
  "forders",
  "flist",
  "foverfill",
  "fstockouts",
  "fprocessing",
  "fcancelled",
  "freturns",
  "frates",
  "fclaim",
  "fprices",
  "flistcheck",
  "fhealth",
  "fforecast",
  "fmasters",
  "team",
  "closing",
  "adsdesk",
  "reviews",
  "pnl",
  "settings",
  "users",
  "password",
  "loading",
] as const;

const FAKE_ORDER_VIEW: Record<string, { view: OrderView; status: StatusFilter } | undefined> = {
  forders: { view: "sku", status: "active" },
  flist: { view: "list", status: "to_accept" },
  fprocessing: { view: "sku", status: "processing" },
  fcancelled: { view: "cancelled", status: "active" },
};

export default async function PreviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV !== "development") notFound();

  const sp = await searchParams;
  const view = typeof sp.view === "string" ? sp.view : "mywork";
  const type = typeof sp.type === "string" && (POST_TYPES as readonly string[]).includes(sp.type) ? (sp.type as PostType) : null;
  const lookups = buildLookups(FAKE_PEOPLE, FAKE_WAREHOUSES);
  const today = todayIST();
  const me = FAKE_PEOPLE[0];
  // Preview only: which role the fake shell is drawn for. It touches no real user, role or access check.
  const role = sp.role === "admin" || sp.role === "warehouse" ? sp.role : "owner";
  const open = FAKE_POSTS.filter((p) => p.status !== "done");

  const users: AdminUser[] = FAKE_PEOPLE.map((p, i) => ({
    id: p.id,
    name: p.name,
    email: `fake.person.${i + 1}@example.test`,
    role: p.role,
    phone: null,
    active: i !== 2,
    mustChangePassword: i === 3,
    warehouseIds: p.role === "warehouse" ? [FAKE_WAREHOUSES[0].id, FAKE_WAREHOUSES[2].id] : [],
  }));

  return (
    <AppShell
      user={{ name: me.name, role, email: `fake.${role}@example.test` }}
      unread={3 + FAKE_ALERTS.length}
      alerts={sp.alerts === "none" ? [] : [...FAKE_ALERTS, ...FAKE_NOTIFICATIONS.filter((n) => !n.read_at)]}
      scope={role === "warehouse" ? "2 warehouses" : "All warehouses"}
      syncedAt={PREVIEW_SYNCED}
    >
      <nav className="sp-card t-caption mb-4 flex flex-wrap gap-x-3 gap-y-1 px-4 py-3">
        <span>Preview (fake data), drawn as {role}:</span>
        {(["owner", "admin", "warehouse"] as const).map((r) => (
          <Link prefetch={false} key={r} href={`/dev/preview?view=${view}&role=${r}`} className={r === role ? "" : "underline"}>
            as {r}
          </Link>
        ))}
        <span aria-hidden="true">|</span>
        {VIEWS.map((v) => (
          <Link prefetch={false} key={v} href={`/dev/preview?view=${v}${role === "owner" ? "" : `&role=${role}`}`} className="underline">
            {v}
          </Link>
        ))}
      </nav>

      {view === "deck" || view === "deckclear" ? <CommandDeck d={fakeDeck(view === "deckclear")} /> : null}
      {view === "dashboard" ? <DashboardBoard d={fakeDashboard()} /> : null}
      {view === "business" ? (() => {
        const start = businessWeekStart(today);
        const w = fakeBusinessWeek(today);
        return (
          <BusinessFrame tab="week" sub={weekSentence(w.cur, w.prev, (n) => formatINR(Math.round(n)))} base="/dev/preview?view=business">
            <WeekTab start={start} days={weekDays(start, today)} today={today} cur={w.cur} prev={w.prev} ready={sp.ready !== "0"} base="/dev/preview?view=business" />
          </BusinessFrame>
        );
      })() : null}
      {view === "btargets" ? (
        <BusinessFrame tab="targets" sub="This month against your monthly targets, from the same figures as the Dashboard.">
          <TargetsTab months={fakePnl().months} today={today} sales={1_500_000} profit={sp.empty === "1" ? null : 240_000} />
        </BusinessFrame>
      ) : null}
      {view === "bdead" ? (
        <BusinessFrame tab="dead" sub="Stock that is not selling, by its value at cost.">
          <DeadTab rows={fakeDeadRows()} warehouses={FAKE_WAREHOUSES.map((w) => ({ id: w.id, name: w.name }))} error={false} />
        </BusinessFrame>
      ) : null}
      {view === "closing" ? (
        <ClosingReport day={typeof sp.day === "string" ? sp.day : today} today={today} rows={sp.empty === "1" ? [] : fakeClosingRows()} ready={sp.ready !== "0"} base="/dev/preview?view=closing" />
      ) : null}
      {view === "pnl" ? (() => {
        const p = fakePnl();
        return <PnlBoard months={p.months} month={p.months[0]?.month ?? null} costing={p.costing} uploads={p.uploads} feePct={p.feePct} reportSkus={p.reportSkus} error={p.error} />;
      })() : null}
      {view === "mywork" || view === "empty" ? <WorkSwitch on="mine" /> : null}
      {view === "mywork" ? <MyWork posts={open} lookups={lookups} today={today} firstName="Test" /> : null}
      {view === "empty" ? <MyWork posts={[]} lookups={lookups} today={today} firstName="Test" /> : null}
      {view === "all" ? (
        <>
          <WorkSwitch on="all" />
          <PageTitle title="All posts" sub={`${FAKE_POSTS.length} posts`} />
          <Filters
            values={{ q: "", type: "", status: "", warehouse: "", assignee: "", priority: "", overdue: true, nl: "", sort: "updated" }}
            effectiveStatus="active"
            people={FAKE_PEOPLE}
            warehouses={FAKE_WAREHOUSES}
            meId={me.id}
          />
          <PostGrid posts={FAKE_POSTS} lookups={lookups} today={today} />
        </>
      ) : null}
      {view === "listings" ? (
        <div className="flex flex-col gap-10">
          {[
            { title: "Open request with details (over the weight limit)", post: { ...FAKE_POSTS[0], type: "new_listing" as const, title: "List rat spray 500 ml on Flipkart", product_name: "Rat spray 500 ml", reference_url: "https://example.test/rat-spray", target_price: 199, mrp: 299, dim_l: 30, dim_b: 20, dim_h: 10, weight_kg: 1.25, platform: "flipkart" as const } },
            { title: "Done, live and over the limit on Flipkart", post: { ...FAKE_POSTS[0], type: "new_listing" as const, status: "done" as const, title: "List rat spray 500 ml", sku: "RS-500", done_at: new Date(`${addDays(today, -2)}T12:00:00+05:30`).toISOString(), done_by: FAKE_PEOPLE[1].id, live_found: true, live_status: "ACTIVE", live_since: today, live_over_weight: true, live_package: { l: 30, b: 20, h: 10, kg: 1.25, total: 7250 } } },
            { title: "Done, not found for 4 days", post: { ...FAKE_POSTS[0], type: "new_listing" as const, status: "done" as const, title: "List fly trap", sku: "FLY-1", done_at: new Date(`${addDays(today, -4)}T12:00:00+05:30`).toISOString(), done_by: FAKE_PEOPLE[1].id, live_found: false } },
          ].map((x) => (
            <div key={x.title}>
              <p className="mb-2 text-sm font-bold text-muted">{x.title}</p>
              <PostView post={x.post} tickets={[]} lookups={lookups} today={today} comments={[]} events={[]} photos={[]} weightLimit={2000} />
            </div>
          ))}
        </div>
      ) : null}
      {view === "post" ? (
        <PostView post={FAKE_POSTS[0]} tickets={FAKE_TICKETS.slice(0, 1)} lookups={lookups} today={today} comments={FAKE_COMMENTS} events={FAKE_EVENTS} photos={[]} weightLimit={2000} />
      ) : null}
      {view === "done" ? (
        <PostView post={FAKE_POSTS[5]} tickets={[]} lookups={lookups} today={today} comments={[]} events={FAKE_EVENTS.slice(3)} photos={[]} weightLimit={2000} />
      ) : null}
      {view === "new" ? (
        <div className="mx-auto max-w-2xl">
          <PageTitle title="New post" sub="Pick a type, then fill the short form." />
          <PostForm key={type ?? "pick"} initial={{ ...EMPTY_POST, type }} people={FAKE_PEOPLE} warehouses={FAKE_WAREHOUSES} canPostListings weightLimit={2000} />
        </div>
      ) : null}
      {view === "tickets" ? (
        <>
          <PageTitle
            title="Tickets"
            sub={
              <>
                <Num>2</Num> open, <Num>1</Num> waiting, <Num tone="bad">2</Num> follow-up due.
              </>
            }
            action={<Link prefetch={false} href="/dev/preview?view=newticket" className={buttonClass("primary", "shrink-0")}>+ Ticket</Link>}
          />
          <TicketFilters values={{ q: "", platform: "", issue: "", tab: "open" }} counts={{ open_count: 2, waiting_count: 1, follow_up_due: 2, closed_count: 1 }} />
          <div className="g-cards">
            {FAKE_TICKETS.map((t) => {
              const post: TicketPost | null = FAKE_POSTS.find((p) => p.id === t.post_id) ?? null;
              return (
                <TicketCard
                  key={t.id}
                  ticket={t}
                  post={post}
                  warehouseName={post?.warehouse_id ? lookups.warehouseName(post.warehouse_id) : null}
                  today={today}
                />
              );
            })}
          </div>
        </>
      ) : null}
      {view === "ticket" || view === "newticket" ? (
        <div>
          <PageTitle title={view === "ticket" ? "VR-T-118" : "New ticket"} />
          <TicketForm
            key={view}
            ticketId={view === "ticket" ? FAKE_TICKETS[0].id : undefined}
            today={today}
            linkedPost={view === "newticket" ? { id: FAKE_POSTS[0].id, number: FAKE_POSTS[0].number, title: FAKE_POSTS[0].title } : null}
            aside={view === "ticket" ? <LinkedPostCard post={{ id: FAKE_POSTS[0].id, number: FAKE_POSTS[0].number, title: FAKE_POSTS[0].title }} /> : undefined}
            initial={
              view === "ticket"
                ? {
                    ...emptyTicket(today),
                    ticket_id: FAKE_TICKETS[0].ticket_id,
                    issue_type: "wrong_return",
                    sku: "FAKE-SKU-RED-XL",
                  }
                : emptyTicket(today)
            }
          />
        </div>
      ) : null}
      {view === "team" ? <TeamBoard d={fakeTeam()} /> : null}
      {view === "reviews" ? <ReviewTracker view={fakeReviews()} /> : null}
      {view === "adsdesk" ? <AdsDesk raw={sp.ads === "none" ? null : fakeAdsDesk()} start={fakeAdsStart()} today="2026-11-11" canErase /> : null}
      {view === "expenses" ? (
        <ExpensesBoard month="2026-10" months={FAKE_EXPENSE_MONTHS} previous={FAKE_EXPENSE_MONTHS[1]} expenses={FAKE_EXPENSES} whatsapp={sp.wa === "none" ? { ...FAKE_WHATSAPP, linkedAs: null, groupId: null, groupName: null } : FAKE_WHATSAPP} today={today} plan={sp.budget === "none" ? { ...FAKE_BUDGET_PLAN, lines: [] } : FAKE_BUDGET_PLAN} locked={sp.locked === "none" ? [] : FAKE_LOCKED} />
      ) : null}
      {view === "notifications" ? (
        <div className="mx-auto max-w-[780px]">
          <PageTitle title="Notifications" sub="3 unread" action={<MarkAllReadButton />} />
          <PushSettings userId={me.id} />
          <NotificationList items={[...FAKE_ALERTS, ...FAKE_NOTIFICATIONS]} />
        </div>
      ) : null}
      {view === "stock" ? (
        <>
          <PageTitle title="Stock" sub="Flipkart stock across the warehouses" />
          {(() => {
            const n = fakeNeedsAction();
            const query = defaultStockQuery(isViewKey(sp.sv) ? sp.sv : "low", { wh: typeof sp.wh === "string" ? sp.wh : "" });
            return (
              <StockDesk
                meta={stockMeta(n.desk)}
                initialQuery={query}
                initialData={buildStockView(n.desk, query, n.soonest)}
                latest={FAKE_SYNC}
                lastDone={FAKE_SYNC}
                canSync
                cover={{ state: n.state, limit: 7, warehouseNames: Object.fromEntries(n.desk.warehouses.map((w) => [w.id, w.name])) }}
              />
            );
          })()}
        </>
      ) : null}
      {view === "stockempty" ? (
        <>
          <PageTitle title="Stock" sub="Flipkart stock across the warehouses" />
          <SyncBar latest={null} lastDone={null} snapshotDate={null} previousDate={null} canSync />
        </>
      ) : null}
      {view === "stockrunning" ? (
        <>
          <PageTitle title="Stock" sub="Flipkart stock across the warehouses" />
          <SyncBar latest={{ ...FAKE_SYNC, status: "running", cursor: 24, total: 66 }} lastDone={FAKE_SYNC} snapshotDate={FAKE_SYNC.snapshotDate} previousDate={null} canSync />
        </>
      ) : null}
      {view.startsWith("f") ? <FlipkartPreview view={view} sp={sp} role={role} /> : null}
      {view === "settings" ? (
        <div>
          <PageTitle title="Settings" sub="Thresholds for the Stock page. They apply the next time anyone opens it." />
          <SettingsForm initial={{ low_stock_threshold: "100", weight_alert_limit: "2000", new_inactive_days: "2", price_drop_percent: "15", dispatch_sla_days: "2", running_out_days: "7", return_rate_percent: "10", return_claim_days: "7", target_sales_month: "1500000", target_profit_month: "", money_low_margin_percent: "10", money_default_fee_percent: "12", money_unpaid_after_days: "15", money_fee_deviation_points: "2", money_upload_reminder_days: "14", money_keep_months: "12" }} />
        </div>
      ) : null}
      {view === "users" ? <UsersAdmin users={users} warehouses={FAKE_WAREHOUSES} meId={me.id} /> : null}
      {view === "password" ? (
        <div className="sp-card g-pad mx-auto max-w-[400px]">
          <ChangePasswordForm />
        </div>
      ) : null}
      {view === "loading" ? (
        <div>
          {/* The 2 px bar a navigation shows along the top, held part-way for the preview. */}
          <div aria-hidden="true" className="vr-nav-bar" style={{ width: "62%" }} />
          <PageTitle title="Loading" sub="The page loader, the small ring for a card, and the Neon V logo" />
          <div className="sp-card">
            <Loader label="Loading Flipkart…" />
          </div>
          <div className="g-grid mt-[14px]">
            <div className="sp-card g-pad span-4">
              <CardLoader label="Loading stock health…" className="h-40" />
            </div>
            <div className="sp-card g-pad span-4">
              <p className="t-label mb-3">Logo sizes: 16, 24, 30, 56</p>
              <div className="flex items-end gap-4">
                <Logo size={16} />
                <Logo size={24} />
                <Logo size={30} />
                <Logo size={56} />
              </div>
            </div>
            <div className="sp-card g-pad span-4 flex flex-col items-center">
              <p className="t-label mb-3 self-start">Sign-in logo</p>
              <LiveLogo size={64} />
            </div>
          </div>
        </div>
      ) : null}
    </AppShell>
  );
}

function FlipkartPreview({ view, sp, role }: { view: string; sp: Record<string, string | string[] | undefined>; role: "owner" | "admin" | "warehouse" }) {
  const today = todayIST();
  const wh = FAKE_WAREHOUSES.map((w) => ({ id: w.id, name: w.name }));
  const stage = sp.stage === "running" || sp.stage === "failed" || sp.stage === "nobackfill" ? sp.stage : "ok";
  const active = view === "fneeds" ? "needs" : FAKE_ORDER_VIEW[view] ? "orders" : view === "freturns" || view === "frates" ? "returns" : view === "fclaim" ? "claim" : view === "fprices" ? "prices" : view === "flistcheck" ? "listingcheck" : view === "fforecast" ? "forecast" : view === "fmasters" ? "masters" : view === "foverfill" ? "overfill" : view === "fstockouts" ? "stockouts" : "health";
  const ordersView = FAKE_ORDER_VIEW[view]?.view ?? "sku";
  const needs = view === "fneeds" ? fakeNeedsAction() : null;
  const health = view === "fhealth" ? fakeHealthRows() : null;
  return (
    <>
      <PageTitle title="Flipkart" sub="Fake data" />
      <TabBar tabs={tabsFor(role)} active={active} counts={active === "returns" || active === "claim" ? { claim: fakeClaimRows(today).filter((r) => r.daysLeft >= 0).length } : {}} />
      {needs ? (
        <NeedsAction
          sections={needs.sections}
          notes={["Running out soon: collecting data, ready on 19 Oct. It needs 7 days of stock history or of shipped orders."]}
          asOf={{ stock: today, today }}
        />
      ) : null}
      {FAKE_ORDER_VIEW[view] ? (
        <OrdersTab
          cards={fakeCards()}
          warehouses={wh}
          state={fakeOrderSync(stage)}
          canSync
          today={today}
          nowIso={new Date().toISOString()}
          initialQuery={defaultQuery(ordersView, {})}
          initialData={fakeOrdersView(ordersView)}
        />
      ) : null}
      {view === "freturns" || view === "frates" ? (
        <ReturnsTab initialPage={fakeReturnsPage().page} initialSummary={fakeReturnsPage().summary} rates={fakeReturnRates(sp.ready !== "0")} historyReady={sp.ready !== "0"} rateLimit={10} warehouses={wh} state={fakeOrderSync(stage)} canSync today={today} />
      ) : null}
      {view === "flistcheck" ? <ListingCheckTab rows={fakeCheckRows()} checkedOn={sp.empty === "1" ? null : today} ready={sp.ready !== "0"} today={today} /> : null}
      {view === "fclaim" ? <ClaimsTab rows={fakeClaimRows(today)} checkedThisWeek={4} ready={sp.ready !== "0"} warehouses={wh} today={today} /> : null}
      {view === "fprices" ? <PricesTab rows={fakePriceRows()} today={today} dropLimit={15} snapshotDate={today} /> : null}
      {view === "foverfill" ? (
        <OverfillTab
          warehouses={FAKE_WAREHOUSES.map((w) => ({ id: w.id, name: w.name }))}
          rows={[
            { sku: "FAKE-SKU-0003", title: "Fake steel bottle, 1 litre, brushed finish", warehouseId: FAKE_WAREHOUSES[2].id, orders: 6, units: 6 },
            { sku: "FAKE-SKU-0011", title: "Fake lunch box set", warehouseId: FAKE_WAREHOUSES[1].id, orders: 3, units: 4 },
            { sku: "FAKE-SKU-0020", title: null, warehouseId: FAKE_WAREHOUSES[2].id, orders: 2, units: 2 },
          ]}
        />
      ) : null}
      {view === "fstockouts" ? <FakeStockouts state={sp.state} today={today} /> : null}
      {view === "fforecast" ? (
        <ForecastTab
          meta={{ today, windowStart: addDays(today, -24), windowEnd: addDays(today, -1), days: 24, asked: 30, historyFrom: addDays(today, -24), snapshot: today }}
          raw={[
            { sku: "FAKE-SKU-RED-XL", wid: FAKE_WAREHOUSES[0].id, title: "Fake red cleaner, extra large pack, long title that wraps", disp: 720, stock: 400 },
            { sku: "FAKE-SKU-RED-XL", wid: FAKE_WAREHOUSES[1].id, title: null, disp: 240, stock: 90 },
            { sku: "FAKE-SKU-BLU-M", wid: FAKE_WAREHOUSES[0].id, title: "Fake blue spray", disp: 48, stock: 1000 },
            { sku: "FAKE-NO-SALES", wid: FAKE_WAREHOUSES[0].id, title: "Never sold", disp: 0, stock: 25 },
            { sku: "FAKE-LINT1", wid: FAKE_WAREHOUSES[0].id, title: "Fake lint remover, rechargeable", disp: 300, stock: 120 },
            { sku: "FAKE-LINT1", wid: FAKE_WAREHOUSES[2].id, title: null, disp: 96, stock: 40 },
            { sku: "fake-lint2", wid: FAKE_WAREHOUSES[1].id, title: "Fake lint remover, two pack", disp: 72, stock: 15 },
            { sku: "FAKE-SHOPSY-LINT2", wid: FAKE_WAREHOUSES[1].id, title: null, disp: 12, stock: 60 },
            { sku: "FAKE-RACK-BLK", wid: FAKE_WAREHOUSES[3].id, title: "Fake black rack, two piece", disp: 30, stock: 200 },
            { sku: "FAKE-RACK-BLK2", wid: FAKE_WAREHOUSES[4].id, title: null, disp: 6, stock: 3 },
            { sku: "FAKE-REMOVED", wid: FAKE_WAREHOUSES[4].id, title: "Removed on the Master SKUs tab: never shown", disp: 600, stock: 3 },
            { sku: "FAKE-BERRY1", wid: FAKE_WAREHOUSES[0].id, title: "Fake berry perfume", disp: 0, stock: 500 },
            { sku: "FAKE-MUSK1", wid: FAKE_WAREHOUSES[0].id, title: "Fake musk perfume", disp: 0, stock: 500 },
            { sku: "FAKE-COMBO", wid: FAKE_WAREHOUSES[0].id, title: "Fake berry + musk combo", disp: 240, stock: 20 },
          ]}
          warehouses={FAKE_WAREHOUSES.map((w) => ({ id: w.id, name: w.name }))}
          window={30}
          masters={[
            { master: "Lint Machine", sku: "FAKE-LINT1" },
            { master: "Lint Machine", sku: "FAKE-LINT2" },
            { master: "Lint Machine", sku: "FAKE-SHOPSY-LINT2" },
            { master: "Black Rack 2pc", sku: "FAKE-RACK-BLK" },
            { master: "Black Rack 2pc", sku: "FAKE-RACK-BLK2", units: 2 },
            { master: "Red Cleaner", sku: "FAKE-SKU-RED-XL" },
            { master: "Product with no Flipkart SKU", sku: "FAKE-GHOST" },
            { master: "Berry Car Perfume", sku: "FAKE-BERRY1" },
            { master: "Musk Car Perfume", sku: "FAKE-MUSK1" },
            { master: "Car Perfume", sku: "FAKE-COMBO" },
          ]}
          removed={["FAKE-REMOVED"]}
          kits={[
            { name: "Car Perfume", parts: [{ name: "Berry Car Perfume", qty: 1 }, { name: "Musk Car Perfume", qty: 1 }] },
            { name: "Shoe Cleaning Kit", parts: [{ name: "Shoe Bottle", qty: 1 }, { name: "Shoe Brush", qty: 1 }] },
          ]}
          inventory={[
            { product: "Lint Machine", wid: FAKE_WAREHOUSES[0].id, pieces: 9000 },
            { product: "Lint Machine", wid: FAKE_WAREHOUSES[1].id, pieces: 1200 },
            { product: "Red Cleaner", wid: FAKE_WAREHOUSES[0].id, pieces: 800 },
            { product: "Black Rack 2pc", wid: FAKE_WAREHOUSES[3].id, pieces: 140 },
            { product: "Berry Car Perfume", wid: FAKE_WAREHOUSES[0].id, pieces: 2176 },
            { product: "Musk Car Perfume", wid: FAKE_WAREHOUSES[0].id, pieces: 1920 },
            { product: "Car Perfume", wid: FAKE_WAREHOUSES[0].id, pieces: 2 },
            { product: "Product only in the warehouse", wid: FAKE_WAREHOUSES[2].id, pieces: 300 },
          ]}
          inventoryUpload={{ at: `${today}T09:00:00Z`, file: "VR Prime API", month: "2026-10" }}
          inventorySync={{ lastOkAt: `${today}T09:00:00Z`, lastTryAt: `${today}T09:00:00Z`, lastError: null }}
          unmatched={["Wardrobe 12pc", "Fake Chopping Board"]}
          canUpload
          allLabel="All warehouses"
        />
      ) : null}
      {view === "fmasters" ? (
        <MastersTab
          products={[
            { id: "00000000-0000-4000-8000-000000000101", code: "180-LINT", name: "Lint Roller 180", kit: [] },
            { id: "00000000-0000-4000-8000-000000000102", code: "ALLIN_ONE", name: "All In One Repellent", kit: [] },
            { id: "00000000-0000-4000-8000-000000000103", code: "8PC-AROMA", name: "Aroma Oil", kit: [] },
            { id: "00000000-0000-4000-8000-000000000104", code: null, name: "Black Rack 2pc", kit: [] },
            { id: "00000000-0000-4000-8000-000000000105", code: null, name: "Berry Car Perfume", kit: [] },
            { id: "00000000-0000-4000-8000-000000000106", code: null, name: "Musk Car Perfume", kit: [] },
            {
              id: "00000000-0000-4000-8000-000000000107",
              code: null,
              name: "Car Perfume",
              kit: [
                { partId: "00000000-0000-4000-8000-000000000105", qty: 1 },
                { partId: "00000000-0000-4000-8000-000000000106", qty: 1 },
              ],
            },
          ]}
          links={[
            { sku: "FAKE-LINT3", masterId: "00000000-0000-4000-8000-000000000101", units: 1 },
            { sku: "FAKE-LINTR1", masterId: "00000000-0000-4000-8000-000000000101", units: 1 },
            { sku: "Shopsy_FAKE-LINT3", masterId: "00000000-0000-4000-8000-000000000101", units: 1 },
            { sku: "FAKE-ALLIN1", masterId: "00000000-0000-4000-8000-000000000102", units: 1 },
            { sku: "FAKE-ALLIN-2", masterId: "00000000-0000-4000-8000-000000000102", units: 2 },
            { sku: "FAKE-OALLIN4", masterId: "00000000-0000-4000-8000-000000000102", units: 4 },
            { sku: "FAKE-RACK1", masterId: "00000000-0000-4000-8000-000000000104", units: 1 },
          ]}
          removed={["FAKE-OLD1", "FAKE-OLD-2", "FAKE-DISCONTINUED"]}
          listings={[
            { sku: "FAKE-LINT3", title: "Fake lint roller" , status: "ACTIVE" },
            { sku: "SH_FAKE-LINTR1", title: "Fake lint roller, Shopsy listing" , status: "ACTIVE" },
            { sku: "FAKE-CLEAN-KIT", title: "Fake laptop cleaning kit, 500 ml, with microfibre cloth, pack of one" , status: "ACTIVE" },
            { sku: "S_FAKE-ALLIN1", title: "Fake all-in-one repellent spray" , status: "ACTIVE" },
            { sku: "FAKE-NEW-THING", title: null , status: "ACTIVE" },
          ]}
          sold={{ "SH_FAKE-LINTR1": 66, "FAKE-CLEAN-KIT": 360, "S_FAKE-ALLIN1": 22 }}
          canReplace
        />
      ) : null}
      {health ? <HealthTab rows={health.rows} total={health.total} taxUnread={0} slaLimit={2} /> : null}
    </>
  );
}

/** Stock-outs with made-up reads: stocked out and back in stock at several locations. ?state=one (a single read), none, or
 *  inactive (only an inactive listing changed). */
function FakeStockouts({ state, today }: { state: string | string[] | undefined; today: string }) {
  const warehouses = FAKE_WAREHOUSES.map((w) => ({ id: w.id, name: w.name }));
  // Bangalore, Bhiwandi, Delhi, Kolkata, Lucknow. null = not listed there.
  const fake = (sku: string, title: string | null, prev: (number | null)[], now: (number | null)[], status = "ACTIVE"): DeskListing => ({
    sku, title, status, listingId: null, inactiveSince: null, beforeTracking: false, dims: null, prev, now, prevStatus: status,
  });
  const listings =
    state === "none"
      ? [fake("FAKE-SKU-0001", "Nothing moved", [5, 0, 9, null, 3], [4, 0, 9, null, 3])]
      : state === "inactive"
        ? [fake("FAKE-SKU-0020", null, [7, 7, 7, 7, 7], [7, 7, 0, 7, 7], "INACTIVE")]
        : [
          fake("FAKE-SKU-0003", "Fake steel bottle, 1 litre, brushed finish", [14, 3, 0, null, 8], [0, 3, 25, null, 0]),
          fake("FAKE-SKU-WITH-A-VERY-LONG-CODE-0005-EXTRA-LONG-PART", "A pretend product with a very long title that has to wrap neatly onto more than one line in a narrow column", [2, 0, 40, 6, null], [0, 120000, 40, 6, null]),
          fake("FAKE-SKU-0011", "Fake lunch box set", [0, 9, 5, 0, 1], [6, 0, 5, 12, 1]),
          fake("FAKE-SKU-0020", null, [7, 7, 7, 7, 7], [7, 7, 0, 7, 7], "INACTIVE"),
        ];
  const previousDate = state === "one" ? null : addDays(today, -1);
  return <StockoutsTab rows={stockChanges({ warehouses, listings, previousDate })} warehouses={warehouses} snapshotDate={today} previousDate={previousDate} today={today} />;
}
