// Run with: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { coverBySku, coversPerWarehouse, daysOfCover, ratePerDay } from "./cover.ts";
import { buildMasterGroups, buildRows, forecastRow, historyNote, kitsFromParts, readForecast, topMovers } from "./forecast.ts";
import { toCsv } from "./csv.ts";
import { MASTER_CSV_HEADERS, masterExportRows, masterLookup, masterPlanSummary, masterUploadRows, parseMasterCsv, parseMasterTable, readMasterPlan, suggestMaster } from "./master-csv.ts";

test("100 units over 10 days: rate 10, forecasts 10 / 70 / 300", () => {
  const r = forecastRow({ sku: "A", wid: null, title: null, disp: 100, stock: 50 }, 10);
  assert.deepEqual([r.rate, r.f1, r.f7, r.f30], [10, 10, 70, 300]);
  assert.equal(r.cover, 5, "50 units at 10 a day last 5 days");
});

test("rounding, and no history or no sales means no cover", () => {
  const r = forecastRow({ sku: "A", wid: null, title: null, disp: 10, stock: 9 }, 7);
  assert.deepEqual([r.f1, r.f7, r.f30], [1, 10, 43], "10/7 = 1.43 a day");
  assert.equal(forecastRow({ sku: "A", wid: null, title: null, disp: 0, stock: 9 }, 7).cover, null);
  const none = forecastRow({ sku: "A", wid: null, title: null, disp: 5, stock: 9 }, 0);
  assert.deepEqual([none.rate, none.f30, none.cover], [0, 0, null]);
});

const raw = [
  { sku: "A", wid: "w1", title: "Alpha", disp: 60, stock: 10 },
  { sku: "A", wid: "w2", title: null, disp: 40, stock: 40 },
  { sku: "B", wid: "w1", title: "Beta", disp: 10, stock: 0 },
];

test("SKUs are summed over warehouses, or split by warehouse", () => {
  const all = buildRows(raw, 10, false);
  const a = all.find((r) => r.sku === "A");
  assert.deepEqual([a?.dispatched, a?.stock, a?.f30, a?.title], [100, 50, 300, "Alpha"]);
  assert.equal(all.length, 2);
  assert.equal(buildRows(raw, 10, true).length, 3);
  assert.deepEqual(buildRows(raw, 10, true, "w2").map((r) => r.sku), ["A"]);
});

test("the top movers are by 30-day forecast", () => {
  assert.deepEqual(topMovers(buildRows(raw, 10, false), 1).map((r) => r.sku), ["A"]);
});

test("a window longer than the history says so", () => {
  const meta = { today: "2026-10-13", windowStart: "2026-09-13", windowEnd: "2026-10-12", days: 30, asked: 30, historyFrom: "2026-09-13", snapshot: null };
  assert.equal(historyNote(meta), null);
  assert.equal(historyNote({ ...meta, days: 24, asked: 30 }), "Based on 24 days of dispatch history (you asked for 30).");
  assert.match(historyNote({ ...meta, days: 0 }) ?? "", /no dispatch history/);
});

test("rows from the database are read safely", () => {
  assert.equal(readForecast(null), null);
  const f = readForecast({ days: "12", asked: 14, window_start: "2026-10-01", rows: [{ sku: "A", wid: null, disp: "5", stock: 2 }, "junk", { nope: 1 }] });
  assert.equal(f?.raw.length, 1);
  assert.deepEqual([f?.meta.days, f?.raw[0].disp, f?.raw[0].stock], [12, 5, 2]);
});

// --- Days of cover: one calculation for the Stock tab, Forecasting and Needs action --------------------------------------

test("cover = stock / (dispatched / days); no rate, no cover", () => {
  assert.equal(ratePerDay(100, 10), 10);
  assert.equal(ratePerDay(0, 10), 0);
  assert.equal(ratePerDay(5, 0), 0);
  assert.equal(daysOfCover(50, 10), 5);
  assert.equal(daysOfCover(0, 10), 0, "no stock left is 0 days");
  assert.equal(daysOfCover(50, 0), null);
});

test("the Stock tab and Forecasting give the same days of cover for the same scope", () => {
  const forecast = buildRows(raw, 10, false).find((r) => r.sku === "A");
  const stock = coverBySku(raw, 10, null).A;
  assert.equal(forecast?.cover, stock.days, "all warehouses");
  const w2 = buildRows(raw, 10, true, "w2").find((r) => r.sku === "A");
  assert.equal(w2?.cover, coverBySku(raw, 10, ["w2"]).A.days, "one warehouse");
  assert.equal(coverBySku(raw, 10, ["w2"]).A.warehouseId, "w2");
});

test("per warehouse cover skips empty stock and SKUs nobody dispatches", () => {
  const covers = coversPerWarehouse([...raw, { sku: "C", wid: "w1", disp: 0, stock: 99 }], 10);
  assert.deepEqual(covers.map((c) => `${c.sku}@${c.warehouseId}:${c.days}`).sort(), ["A@w1:1.6666666666666667", "A@w2:10"].sort());
});

// --- By product (master) ---------------------------------------------------------------------------------------

const lookup = masterLookup([
  { master: "Lint Machine", sku: "LINT1" },
  { master: "Lint Machine", sku: "LINT2" },
  { master: "Lint Machine", sku: "Shopsy_LINT2" },
  { master: "Rack", sku: "RACKC1" },
  { master: "Never sold", sku: "GHOST1" },
]);

test("a product combines its Flipkart SKUs: stock and rate are sums, forecasts and cover come from the sums", () => {
  const rows = [
    { sku: "LINT1", wid: "w1", title: "Lint", disp: 70, stock: 100 },
    { sku: "LINT1", wid: "w2", title: "Lint", disp: 35, stock: 20 },
    { sku: "lint2", wid: "w1", title: null, disp: 14, stock: 5 }, // matched in any case
    { sku: "SHOPSY_LINT2", wid: "w1", title: null, disp: 0, stock: 7 },
    { sku: "RACKC1", wid: "w1", title: null, disp: 7, stock: 0 },
    { sku: "OTHER1", wid: "w1", title: null, disp: 3, stock: 1 },
  ];
  const { groups, unmapped } = buildMasterGroups(rows, 7, lookup);
  const lint = groups.find((g) => g.name === "Lint Machine");
  assert.ok(lint);
  assert.deepEqual(lint.children.map((c) => c.sku), ["LINT1", "lint2", "SHOPSY_LINT2"]);
  assert.equal(lint.total.stock, 132);
  assert.equal(lint.total.rate, 17, "(105 + 14 + 0) / 7 = 15 + 2 + 0");
  assert.equal(lint.total.rate, lint.children.reduce((n, c) => n + c.rate, 0));
  assert.deepEqual([lint.total.f1, lint.total.f7, lint.total.f30], [17, 119, 510]);
  assert.equal(lint.total.f30, lint.children.reduce((n, c) => n + c.f30, 0), "30-day forecast = sum of the children here");
  assert.equal(lint.total.cover, 132 / 17);
  assert.deepEqual(lint.children.map((c) => c.units), [1, 1, 1]);
  assert.equal(groups.some((g) => g.name === "Never sold"), false, "a product with no Flipkart SKU in the data is left out");
  assert.deepEqual(unmapped.map((u) => u.sku), ["OTHER1"]);
});

test("units per order: a 2pc listing counts 2 in the product's stock, rate and forecast", () => {
  const l = masterLookup([{ master: "Rack", sku: "RACK1" }, { master: "Rack", sku: "RACK2PC", units: 2 }]);
  const rows = [
    { sku: "RACK1", wid: "w1", title: null, disp: 70, stock: 10 },
    { sku: "RACK2PC", wid: "w1", title: null, disp: 35, stock: 4 },
  ];
  const g = buildMasterGroups(rows, 7, l).groups[0];
  assert.deepEqual([g.total.stock, g.total.rate, g.total.f7], [18, 20, 140], "10 + 4x2 in stock; 10 + 5x2 a day");
  assert.equal(g.children.find((c) => c.sku === "RACK2PC")?.rate, 5, "the child keeps its own listing numbers");
});

test("removed SKUs are left out of the products and of Unmapped", () => {
  const rows = [
    { sku: "LINT1", wid: "w1", title: null, disp: 7, stock: 1 },
    { sku: "OTHER1", wid: "w1", title: null, disp: 7, stock: 1 },
    { sku: "OTHER2", wid: "w1", title: null, disp: 7, stock: 1 },
  ];
  const { groups, unmapped } = buildMasterGroups(rows, 7, lookup, null, new Set(["LINT1", "OTHER2"]));
  assert.deepEqual([groups.length, unmapped.map((u) => u.sku)], [0, ["OTHER1"]]);
});

test("the warehouse filter applies to the children before they are combined", () => {
  const rows = [
    { sku: "LINT1", wid: "w1", title: null, disp: 70, stock: 100 },
    { sku: "LINT1", wid: "w2", title: null, disp: 35, stock: 20 },
  ];
  const { groups } = buildMasterGroups(rows, 7, lookup, "w2");
  assert.deepEqual([groups[0].total.stock, groups[0].total.rate], [20, 5]);
});

test("a kit makes as many as its scarcest part allows, added to its own stock", () => {
  assert.equal(kitsFromParts([{ qty: 1, stock: 500 }, { qty: 1, stock: 500 }]), 500, "500 Berry + 500 Musk = 500 combos");
  assert.equal(kitsFromParts([{ qty: 1, stock: 500 }, { qty: 2, stock: 300 }]), 150);
  assert.equal(kitsFromParts([{ qty: 1, stock: 500 }, { qty: 1, stock: 0 }]), 0);
  assert.equal(kitsFromParts([]), 0);
  const l = masterLookup([{ master: "Berry", sku: "BERRY1" }, { master: "Musk", sku: "MUSK2", units: 2 }, { master: "Combo", sku: "COMBO1" }]);
  const rows = [
    { sku: "BERRY1", wid: "w1", title: null, disp: 0, stock: 500 },
    { sku: "MUSK2", wid: "w1", title: null, disp: 0, stock: 250 }, // 2-packs: 500 Musk
    { sku: "COMBO1", wid: "w1", title: null, disp: 70, stock: 30 },
  ];
  const kits = [{ name: "Combo", parts: [{ name: "Berry", qty: 1 }, { name: "Musk", qty: 1 }] }];
  const { groups } = buildMasterGroups(rows, 7, l, null, new Set(), kits);
  const combo = groups.find((g) => g.name === "Combo");
  assert.deepEqual(combo?.kit, { own: 30, canMake: 500, parts: [{ name: "Berry", qty: 1, stock: 500 }, { name: "Musk", qty: 1, stock: 500 }] });
  assert.deepEqual([combo?.total.stock, combo?.total.rate, combo?.total.cover], [530, 10, 53]);
  assert.equal(groups.find((g) => g.name === "Berry")?.total.stock, 500, "the parts keep their own stock");
  const solo = buildMasterGroups([], 7, l, null, new Set(), [{ name: "Shoe Kit", parts: [{ name: "Nothing", qty: 1 }] }]).groups;
  assert.deepEqual([solo[0].name, solo[0].total.stock, solo[0].kit?.canMake], ["Shoe Kit", 0, 0], "a kit with no SKU of its own still shows");
});

test("master CSV: exact spelling kept, header checked, one product per SKU", () => {
  const ok = parseMasterCsv('\uFEFFmaster_name,channel_sku\r\nLint Machine,LINT1\r\n"Rack, black",\" RACK1\"\r\nLint Machine,LINT1\r\n');
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.rows, [{ master: "Lint Machine", sku: "LINT1" }, { master: "Rack, black", sku: " RACK1" }], "quotes, commas, a leading space, a repeated line");
  assert.match(parseMasterCsv("colour,size\nA,B").errors[0], /master_name/);
  assert.match(parseMasterCsv("master_code,colour\nA,B").errors[0], /master_name and channel_sku/, "the full list needs a name and a SKU");
  assert.match(parseMasterCsv("master_name,channel_sku\nA,X1\nB,X1").errors[0], /already under "A"/);
  assert.match(parseMasterCsv("master_name,channel_sku\n,X1").errors[0], /name \(or code\) is empty/);
});

test("master CSV: a product line without a SKU is read, so the download can list every product", () => {
  const p = parseMasterCsv("master_code,master_name,channel_sku,units_per_order\n190-BLADE,Spare Blade,,\n,Hand Made,,\n180-LINT,Lint Machine,LINT-1,1\n200-ONLY,,ONLY-1,\n");
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.rows, [
    { master: "Spare Blade", sku: "", code: "190-BLADE" },
    { master: "Hand Made", sku: "" },
    { master: "Lint Machine", sku: "LINT-1", units: 1, code: "180-LINT" },
    { master: "", sku: "ONLY-1", code: "200-ONLY" },
  ]);
  assert.deepEqual(masterUploadRows(p.rows), p.rows, "the rows sent to the database are the parsed rows, nothing more");
});

test("FK-18: a SKU, name or code that starts with = + - @ comes back from the download exactly as it was", () => {
  const csv = toCsv(MASTER_CSV_HEADERS, [["-CODE", "=Name", "-SKU", 1], ["B", "Plain", "+SKU2", 2], ["C", "At", "@SKU3", 1]]);
  assert.ok(csv.includes("'-SKU") && csv.includes("'=Name") && csv.includes("'-CODE"), "the download guards them with an apostrophe");
  const back = parseMasterCsv(csv);
  assert.deepEqual(back.errors, []);
  assert.deepEqual(back.rows.map((r) => [r.code, r.master, r.sku]), [["-CODE", "=Name", "-SKU"], ["B", "Plain", "+SKU2"], ["C", "At", "@SKU3"]]);
  assert.deepEqual(parseMasterCsv("master_name,channel_sku\nA,'PLAIN\nB,O'NEIL\nC,''PLAIN").rows.map((r) => r.sku), ["'PLAIN", "O'NEIL", "''PLAIN"], "an apostrophe that is not a guard stays");
  assert.deepEqual(parseMasterTable([["master_name", "channel_sku"], ["A", "'-X1"]], false).rows, [{ master: "A", sku: "-X1" }], "the Excel import reads the same file the same way");
});

test("FK-19: one SKU listed twice with different units per order is refused, in the upload and in the import", () => {
  assert.match(parseMasterCsv("master_name,channel_sku,units_per_order\nA,X1,1\nA,X1,2").errors[0], /Line 3: SKU "X1" is listed twice with different units per order \(1 and 2\)/);
  assert.match(parseMasterCsv("master_name,channel_sku,units_per_order\nA,X1,\nA,X1,3").errors[0], /\(1 and 3\)/, "no units means 1");
  assert.deepEqual(parseMasterCsv("master_name,channel_sku,units_per_order\nA,X1,\nA,X1,1").errors, [], "1 and nothing are the same");
  assert.match(parseMasterTable([["master_name", "channel_sku", "units"], ["A", "X1", "1"], ["A", "X1", "3"]], false).errors[0], /different units/);
});

test("FK-20: one SKU listed twice must agree on name, code and units; a different code is refused, never dropped", () => {
  const H = "master_code,master_name,channel_sku,units_per_order\n";
  assert.match(parseMasterCsv(`${H}C1,N,X,1\nC2,N,X,1`).errors[0], /Line 3: SKU "X" is listed twice with different master codes \("C1" and "C2"\)/, "two codes: this was read as one line with code C1");
  assert.match(parseMasterCsv(`${H},M,X2,1\nC3,M,X2,1`).errors[0], /Line 3: SKU "X2" is listed twice with different master codes \(no code and "C3"\)/, "a code on the second line only: it was dropped");
  assert.match(parseMasterCsv(`${H}C3,M,X2,1\n,M,X2,1`).errors[0], /\("C3" and no code\)/, "a code on the first line only");
  assert.match(parseMasterCsv(`${H}C1,N,X,1\nC1,Other,X,1`).errors[0], /already under "N"/, "two names");
  assert.match(parseMasterCsv(`${H}C1,N,X,1\nC1,,X,1`).errors[0], /already under "N"/, "a name on one line only");
  assert.match(parseMasterCsv(`${H}C1,N,X,1\nC1,N,X,2`).errors[0], /different units per order \(1 and 2\)/, "two units");
  assert.equal(parseMasterCsv(`${H}C1,N,X,1\nC2,N,X,1\nC1,N,Y,1\nC1,N,Y,2`).errors.length, 2, "every conflict is reported");
  const same = parseMasterCsv(`${H}C1,N,X,2\nC1,N,X,2\nC1,N,Y,\nC1,N,Y,1\n`);
  assert.deepEqual(same.errors, [], "lines that agree on everything are fine");
  assert.deepEqual(same.rows, [{ master: "N", sku: "X", units: 2, code: "C1" }, { master: "N", sku: "Y", code: "C1" }], "and each SKU is kept once, with its code");
  assert.match(parseMasterTable([["master_code", "master_name", "channel_sku"], ["C1", "N", "X"], ["C2", "N", "X"]], false).errors[0], /different master codes/, "the Excel import refuses it too");
});

test("FK-21: a value that really starts with an apostrophe and then = + - @ comes back exactly, and every such cell stays guarded", () => {
  for (const ch of ["=", "+", "-", "@"]) {
    const values = [`${ch}V`, `'${ch}V`, `''${ch}V`, `'''${ch}V`];
    const products = values.map((v, i) => ({ id: `p${i}`, code: `${v}-C`, name: `${v} name` }));
    const links = values.map((v, i) => ({ sku: `${v}-S`, masterId: `p${i}`, units: i + 1 }));
    const csv = toCsv(MASTER_CSV_HEADERS, masterExportRows(products, links));
    const cells = csv.trim().split("\r\n").slice(1).flatMap((l) => l.split(",").slice(0, 3));
    assert.equal(cells.length, 12);
    for (const c of cells) assert.match(c, /^'/, `"${c}" starts with an apostrophe, so a spreadsheet shows it as text and does not run it`);
    const back = parseMasterCsv(csv);
    assert.deepEqual(back.errors, []);
    assert.deepEqual(
      back.rows.map((r) => [r.code, r.master, r.sku, r.units]).sort(),
      values.map((v, i) => [`${v}-C`, `${v} name`, `${v}-S`, i + 1]).sort(),
      `codes, names and SKUs that start with ${ch}, '${ch}, ''${ch} and '''${ch} are read back exactly`,
    );
  }
  // Values the guard does not concern are written and read as they are.
  const plain = masterExportRows([{ id: "p", code: "'CODE", name: "O'Neil" }], [{ sku: "'PLAIN", masterId: "p", units: 1 }, { sku: " -LEAD", masterId: "p", units: 1 }, { sku: " SPACE ", masterId: "p", units: 1 }]);
  assert.deepEqual(plain.map((r) => r[2]).sort(), [" -LEAD", " SPACE ", "'PLAIN"], "no extra apostrophe");
  assert.deepEqual(parseMasterCsv(toCsv(MASTER_CSV_HEADERS, plain)).rows.map((r) => [r.code, r.master, r.sku].join("|")).sort(), ["'CODE|O'Neil| -LEAD", "'CODE|O'Neil| SPACE ", "'CODE|O'Neil|'PLAIN"]);
  // A file from before this fix, or typed by hand: one apostrophe before = + - @ is still a guard.
  assert.deepEqual(parseMasterCsv("master_code,master_name,channel_sku\n'-C,'=N,'+S\nB,P,'@T").rows.map((r) => [r.code, r.master, r.sku]), [["-C", "=N", "+S"], ["B", "P", "@T"]]);
});

test("FK-22: a SKU cell with only spaces, tabs or non-breaking spaces is an empty SKU; a SKU with spaces around it is kept", () => {
  const blank = parseMasterCsv("master_name,channel_sku,units_per_order\nA,\t,\nB, ,\nC,   ,\nD, \t  ,\nE,'\t,\n");
  assert.deepEqual(blank.errors, [], "two products with a tab in the SKU cell do not clash");
  assert.deepEqual(blank.rows, [{ master: "A", sku: "" }, { master: "B", sku: "" }, { master: "C", sku: "" }, { master: "D", sku: "" }, { master: "E", sku: "" }]);
  assert.deepEqual(masterUploadRows(blank.rows).map((r) => r.sku), ["", "", "", "", ""], "the database is sent an empty SKU, never a tab it would link");
  const kept = parseMasterCsv("master_name,channel_sku\nA, LEAD\nA,TRAIL \nA,\tTAB\nA,NB SP\nA, X\n");
  assert.deepEqual(kept.errors, []);
  assert.deepEqual(kept.rows.map((r) => r.sku), [" LEAD", "TRAIL ", "\tTAB", "NB SP", " X"], "a SKU with anything in it is not trimmed");
  assert.deepEqual(parseMasterCsv("master_name,channel_sku\nA,X\n,\t\n").rows, [{ master: "A", sku: "X" }], "a line with no name and a blank SKU is a blank line");
  assert.deepEqual(parseMasterTable([["master_name", "channel_sku"], ["A", " "]], false).rows, [{ master: "A", sku: "" }], "the Excel import reads it the same way");
});

test("master download: every product is in it, and reading it back gives the same products, SKUs and units", () => {
  const products = [
    { id: "p1", code: "180-LINT", name: "Lint Machine" },
    { id: "p2", code: "190-BLADE", name: "Spare Blade" }, // no SKU
    { id: "p3", code: null, name: "Hand Made" },
    { id: "p4", code: null, name: "Combo" }, // no SKU, no code
  ];
  const links = [
    { sku: "LINT-2PC", masterId: "p1", units: 2 },
    { sku: "LINT-1", masterId: "p1", units: 1 },
    { sku: " HM-1", masterId: "p3", units: 1 },
    { sku: "hm-1x", masterId: "p3", units: 1 },
    { sku: "HM-1X", masterId: "p3", units: 3 },
    { sku: "-DASH", masterId: "p3", units: 1 },
    { sku: "GHOST", masterId: "gone", units: 1 }, // a link whose product is not in the list is left out, as before
  ];
  const rows = masterExportRows(products, links);
  assert.equal(rows.length, 8);
  assert.deepEqual(rows.filter((r) => r[2] === ""), [["190-BLADE", "Spare Blade", "", ""], [null, "Combo", "", ""]], "one line with an empty SKU for each product that has none");
  const back = parseMasterCsv(toCsv(MASTER_CSV_HEADERS, rows));
  assert.deepEqual(back.errors, []);
  const key = (r: { master: string; sku: string; units?: number; code?: string }) => `${r.code ?? ""}|${r.master}|${r.sku}|${r.units ?? ""}`;
  assert.deepEqual(
    back.rows.map(key).sort(),
    [
      "180-LINT|Lint Machine|LINT-1|1",
      "180-LINT|Lint Machine|LINT-2PC|2",
      "190-BLADE|Spare Blade||",
      "|Combo||",
      "|Hand Made| HM-1|1",
      "|Hand Made|-DASH|1",
      "|Hand Made|HM-1X|3",
      "|Hand Made|hm-1x|1",
    ].sort(),
    "a leading space, two spellings that differ only in case and a leading dash all survive",
  );
});

test("upload preview: the database's answer is read safely, and an answer without a fingerprint is not used", () => {
  const plan = readMasterPlan({
    rows: 12,
    changes: 4,
    fingerprint: "0123456789abcdef0123456789abcdef",
    skus: { total: 10, added: 2, moved: 1, units_changed: 0, unchanged: 7, unlinked: 1 },
    products: { before: 8, after: 8, added: 0, renamed: 0, codes_set: 0, names_kept: 1, left_without_sku: 1, without_sku_after: 4, removed: 0 },
    costs: { before: 5, removed: 0 },
    excluded_restored: 0,
    lists: { left_without_sku: ["Old Thing"], unlinked_skus: ["OLD-1", 7], moved_skus: [{ sku: "X1", from: "A", to: "B" }], names_kept: [{ code: "180-LINT", file: "Lint", kept: "Lint Machine" }] },
  });
  assert.ok(plan);
  assert.deepEqual(plan.skus, { total: 10, added: 2, moved: 1, unitsChanged: 0, unchanged: 7, unlinked: 1 });
  assert.deepEqual([plan.products.withoutSkuAfter, plan.products.namesKept, plan.costs.before], [4, 1, 5]);
  assert.deepEqual(plan.lists.unlinkedSkus, ["OLD-1"], "only text is listed");
  assert.deepEqual(plan.lists.movedSkus, [{ sku: "X1", from: "A", to: "B" }]);
  assert.deepEqual(plan.lists.removedProducts, [], "a missing list is empty");
  assert.equal(masterPlanSummary(plan), "2 SKUs added, 1 SKU moved, 1 SKU unlinked");
  assert.equal(masterPlanSummary({ ...plan, skus: { ...plan.skus, added: 0, moved: 0, unlinked: 0 } }), "nothing changes");
  assert.equal(readMasterPlan({ changes: 0, fingerprint: "nope" }), null);
  assert.equal(readMasterPlan({ fingerprint: "0123456789abcdef0123456789abcdef" }), null, "no count of changes, no plan");
  assert.equal(readMasterPlan(null), null);
  assert.equal(readMasterPlan([]), null);
});

test("lookup: exact first, then any case; a spelling two products share in different case matches nothing", () => {
  const l = masterLookup([{ master: "A", sku: "Sh_X" }, { master: "A", sku: "SH_x" }, { master: "B", sku: "dup" }, { master: "C", sku: "DUP" }]);
  assert.equal(l("Sh_X")?.master, "A");
  assert.equal(l("sh_x")?.master, "A", "both spellings are the same product, so any case is fine");
  assert.equal(l("DUP")?.master, "C", "exact wins");
  assert.equal(l("Dup"), null, "ambiguous in any case");
  assert.equal(l(" SH_X"), null, "a space is part of the SKU");
});

test("master tables: optional code and units columns, a product list without SKUs for the import", () => {
  const full = parseMasterCsv("Master Code,Master_Name,Flipkart SKU,Units per order\n180-LINT,Lint 180,LINT3,\n180-LINT,Lint 180,LINT3X2,2\n");
  assert.deepEqual(full.errors, []);
  assert.deepEqual(full.rows, [
    { master: "Lint 180", sku: "LINT3", code: "180-LINT" },
    { master: "Lint 180", sku: "LINT3X2", units: 2, code: "180-LINT" },
  ]);
  assert.match(parseMasterCsv("master_name,channel_sku,units\nA,X,0").errors[0], /whole number from 1 to 1000/);
  const products = parseMasterTable([["Master SKU", "Name"], ["8PC-AROMA", "Aroma Oil"], ["", ""]], false);
  assert.deepEqual(products, { rows: [{ master: "Aroma Oil", sku: "", code: "8PC-AROMA" }], errors: [] });
});

test("suggestions come from the linked SKU that looks most like it", () => {
  const rows = [{ master: "Lint 180", sku: "LINTR1" }, { master: "Car Rat 2pc", sku: "SH_NRATT2" }, { master: "Snake 4pc", sku: "SNAKE4" }];
  assert.equal(suggestMaster("Shopsy_LINTR1", rows), "Lint 180", "same stem once the channel prefix is gone");
  assert.equal(suggestMaster("S_NRATT2", rows), "Car Rat 2pc");
  assert.equal(suggestMaster("SNAKE-4", rows), "Snake 4pc");
  assert.equal(suggestMaster("ZZZ1", rows), null);
});
