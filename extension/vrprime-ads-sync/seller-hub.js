// VRPRIME Ads Sync: runs inside Seller Hub, and only in the tab the Ads Desk (hub.vrprime.in) opened with its
// "Sync reports" or "Connect Seller Hub" button. When the Ads Desk asks, it downloads the five PLA reports with the
// page's own download request and hands the files back to the Ads Desk tab. It never changes anything on Flipkart, and
// talks to no address other than Seller Hub itself and the Ads Desk tab that opened it.
(() => {
  const HUB = "https://hub.vrprime.in";
  const TAB_NAME = "vrprime-seller-hub";
  const STORE = "vrads_templates";
  if (window.name !== TAB_NAME || !window.opener || window.__vrprimeAdsSync) return;
  window.__vrprimeAdsSync = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const say = (message) => {
    try {
      window.opener.postMessage(message, HUB);
    } catch {
      // The Ads Desk tab was closed: nothing to tell.
    }
  };
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const NAMES = { daily: "Consolidated_Daily", fsn: "Consolidated_FSN", st: "Search_Term", kw: "Keyword", pl: "Placement" };
  const LABELS = { daily: "Consolidated Daily", fsn: "Consolidated FSN", st: "Search Term", kw: "Keyword", pl: "Placement Performance" };

  /** Which report a download request asks for, from the columns it groups by. */
  const kindOf = (body) => {
    try {
      const names = (body.queries?.[0]?.query?.group_by ?? []).map((g) => g?.name);
      if (names.includes("placement_type")) return "pl";
      if (names.includes("augmented_query")) return "st";
      if (names.includes("attributed_keyword")) return "kw";
      if (names.includes("sku_id")) return "fsn";
      if (names.includes("date") && names.includes("campaign_id")) return "daily";
    } catch {
      // Not a report request.
    }
    return null;
  };
  const templates = () => {
    try {
      return JSON.parse(localStorage.getItem(STORE) || "{}") || {};
    } catch {
      return {};
    }
  };

  // Seller Hub's own download request carries the headers it must be sent with. They are kept in this tab's memory only
  // and used only for requests back to Seller Hub. Each report downloaded by hand here also teaches the request to repeat.
  // Seller Hub replaces window.fetch with its own wrapper while it loads, so the watcher is put on top of whatever is
  // there now: when the tab opens, when it has loaded, and again just before a download is started.
  let pageFetch = window.fetch;
  let headers = null;
  function watch() {
    if (window.fetch && window.fetch.__vrprimeAdsSync) return;
    const inner = window.fetch;
    pageFetch = inner;
    const watched = function (input, init) {
      try {
        const url = String((input && input.url) || input);
        if (url.includes("/fed-ads/download") && init && init.headers) {
          headers = init.headers;
          if (typeof init.body === "string") {
            const kind = kindOf(JSON.parse(init.body));
            if (kind) localStorage.setItem(STORE, JSON.stringify({ ...templates(), [kind]: init.body }));
          }
        }
      } catch {
        // Never get in the page's way.
      }
      return inner.apply(this, arguments);
    };
    watched.__vrprimeAdsSync = true;
    window.fetch = watched;
  }
  watch();
  window.addEventListener("load", watch);

  let working = false;
  let acked = null;

  async function run(job) {
    const fail = (text) => say({ type: "vrprime-ads-error", id: job.id, text });
    const T = templates();
    const missing = Object.keys(NAMES).filter((k) => typeof T[k] !== "string");
    if (missing.length) {
      return fail(`Seller Hub has not shown this browser how to download: ${missing.map((k) => LABELS[k]).join(", ")}. In the Seller Hub tab choose each of those reports (Ad Product PLA) and press Download once, then press Sync reports again.`);
    }
    say({ type: "vrprime-ads-progress", id: job.id, text: "Opening Seller Hub…" });
    let button = null;
    for (let i = 0; i < 80 && !button; i++) {
      button = [...document.querySelectorAll("button")].find((b) => /Download/.test(b.innerText)) ?? null;
      if (!button) await sleep(500);
    }
    if (!button) return fail("Seller Hub's ads reports page did not open. Sign in to Seller Hub in this browser, then press Sync reports again.");
    watch();
    headers = null;
    button.click();
    for (let i = 0; i < 60 && !headers; i++) await sleep(250);
    if (!headers) return fail("Seller Hub did not start a download. Open Ads → Reports → Other Reports there and try again.");

    const files = [];
    const failed = [];
    for (const [kind, from, to] of job.jobs) {
      say({ type: "vrprime-ads-progress", id: job.id, text: `Downloading ${LABELS[kind]}…` });
      const body = JSON.parse(T[kind]);
      body.dateRange = { ...body.dateRange, startDate: from, endDate: to };
      if (body.requestId) body.requestId = crypto.randomUUID();
      try {
        const res = await pageFetch("/fed-ads/download/table", { method: "POST", headers, credentials: "include", body: JSON.stringify(body) });
        const blob = await res.blob();
        if (res.status === 200 && blob.size > 100) files.push({ name: `${NAMES[kind]}_${from}_${to}.csv`, blob });
        else failed.push(LABELS[kind]);
      } catch {
        failed.push(LABELS[kind]);
      }
    }
    if (!files.length) return fail("Seller Hub did not give any of the reports. Sign in to Seller Hub again and press Sync reports.");
    say({ type: "vrprime-ads-progress", id: job.id, text: "Handing the reports to the Ads Desk…" });
    for (let i = 0; i < 40 && acked !== job.id; i++) {
      say({ type: "vrprime-ads-reports", id: job.id, files, failed });
      await sleep(1500);
    }
  }

  window.addEventListener("message", (e) => {
    if (e.origin !== HUB || e.source !== window.opener) return;
    const d = e.data;
    if (!d || typeof d.id !== "string") return;
    if (d.type === "vrprime-ads-ack") acked = d.id;
    if (d.type === "vrprime-ads-ping" && !working) say({ type: "vrprime-ads-ready", version: "1.0.1" });
    if (d.type !== "vrprime-ads-go" || working || !Array.isArray(d.jobs)) return;
    const jobs = d.jobs.filter((j) => Array.isArray(j) && NAMES[j[0]] && DAY.test(j[1]) && DAY.test(j[2]) && j[1] <= j[2]).slice(0, 5);
    if (!jobs.length) return;
    working = true;
    void run({ id: d.id, jobs }).finally(() => (working = false));
  });

  // Tell the Ads Desk this tab is ready, until it answers or half a minute has gone by.
  (async () => {
    for (let i = 0; i < 20 && !working; i++) {
      say({ type: "vrprime-ads-ready", version: "1.0.1" });
      await sleep(1500);
    }
  })();
})();
