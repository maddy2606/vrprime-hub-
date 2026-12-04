// P0-2 (FK-1, FK-2, FK-18, FK-19): "Upload CSV" on Master SKUs must never lose a product's cost, must show a preview
// first, and must save only what the preview showed.
//
// REAL: src/lib/csv.ts, src/lib/master-csv.ts (download rows, parser, the rows sent to the database) and the SQL
// functions from the repo's migrations, in a throwaway local database. FAKE: every row.
//
// Run:  node --test supabase/tests/local/      (needs the local server described in README.md)
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, before, after } from "node:test";
import { fileURLToPath } from "node:url";
import { toCsv } from "../../../src/lib/csv.ts";
import { MASTER_CSV_HEADERS, masterExportRows, masterUploadRows, parseMasterCsv } from "../../../src/lib/master-csv.ts";
import { buildTemplate, freshDb, dropDb, exec, q, J, T, asUser, asAnon, asService, addUser, MIGRATIONS, migrationFiles } from "./db.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATION = "20261203190000_master_upload_safe.sql";
const ROLLBACK = join(HERE, "..", "..", "proposals", "20261203190000_master_upload_safe.rollback.sql");
// md5 of the function body that is live before this change (20261019091000_replace_keeps_kits.sql), line ends as LF.
const OLD_BODY_MD5 = "20bd26e1d8329bfc0516a8c3a64443f5";

const DB = "t_master_upload";
const OWNER = "00000000-0000-0000-0000-00000000aaaa";
const ADMIN = "00000000-0000-0000-0000-00000000bbbb";
const WH = "20000000-0000-0000-0000-000000000001";
const P = {
  lint: "10000000-0000-0000-0000-000000000001", // linked, costed, in the inventory
  blade: "10000000-0000-0000-0000-000000000002", // NOT linked, costed, in the inventory with stock
  old: "10000000-0000-0000-0000-000000000003", // linked, costed, has a code the inventory does not list
  hand: "10000000-0000-0000-0000-000000000004", // linked, costed, no code
  kit: "10000000-0000-0000-0000-000000000005", // a kit, not linked
  part: "10000000-0000-0000-0000-000000000006", // a kit part, not linked
  dash: "10000000-0000-0000-0000-000000000007", // linked through a SKU that starts with "-"
  costly: "10000000-0000-0000-0000-000000000008", // NOT linked, no code, costed
};

before(() => buildTemplate());
after(() => dropDb(DB));

function seed() {
  freshDb(DB);
  addUser(DB, OWNER, "owner");
  addUser(DB, ADMIN, "admin");
  // The migrations pre-fill real product names and SKU links; the tests work on fake rows only.
  exec(DB, `
    truncate public.sku_master, public.master_costs, public.master_products cascade;
    truncate public.sku_excluded;
    truncate public.warehouses cascade;
    insert into public.warehouses (id, name) values ('${WH}', 'Main');
    insert into public.master_products (id, name, code, kit_parts) values
      ('${P.lint}', 'Lint Machine', '180-LINT', '[]'),
      ('${P.blade}', 'Spare Blade', '190-BLADE', '[]'),
      ('${P.old}', 'Old Name', '200-OLD', '[]'),
      ('${P.hand}', 'Hand Made', null, '[]'),
      ('${P.kit}', 'Combo', null, '[{"part":"${P.part}","qty":1}]'),
      ('${P.part}', 'Combo Part', null, '[]'),
      ('${P.dash}', 'Dash Thing', '210-DASH', '[]'),
      ('${P.costly}', 'Costed No Code', null, '[]');
    insert into public.sku_master (channel_sku, master_id, units_per_order) values
      ('LINT-1', '${P.lint}', 1), ('LINT-2PC', '${P.lint}', 2), ('OLD-1', '${P.old}', 1),
      (' HM-1', '${P.hand}', 1), ('hm-1x', '${P.hand}', 1), ('HM-1X', '${P.hand}', 3), ('-DASH1', '${P.dash}', 1);
    insert into public.master_costs (master_id, cost, updated_by) values
      ('${P.lint}', 100, '${OWNER}'), ('${P.blade}', 50, '${OWNER}'), ('${P.old}', 70, '${OWNER}'),
      ('${P.hand}', 30, '${OWNER}'), ('${P.costly}', 20, '${OWNER}');
    insert into public.sku_excluded (channel_sku, excluded_by) values ('GONE-1', '${OWNER}');`);
  // The inventory system lists two of the codes, under the same names.
  q(DB, asService + `select public.inventory_sync_save(${J([{ code: "180-LINT", name: "Lint Machine", wid: WH, pieces: 5 }, { code: "190-BLADE", name: "Spare Blade", wid: WH, pieces: 7 }])});`);
}

/** One fingerprint per table, over every column of every row, and the row counts. */
const prints = () =>
  q(DB, `select json_build_object(
    'products', (select md5(coalesce(string_agg(md5(t::text), '' order by t.id), '')) from public.master_products t),
    'links', (select md5(coalesce(string_agg(md5(t::text), '' order by t.channel_sku), '')) from public.sku_master t),
    'costs', (select md5(coalesce(string_agg(md5(t::text), '' order by t.master_id), '')) from public.master_costs t),
    'excluded', (select md5(coalesce(string_agg(md5(t::text), '' order by t.channel_sku), '')) from public.sku_excluded t),
    'counts', json_build_array((select count(*) from public.master_products), (select count(*) from public.sku_master),
                               (select count(*) from public.master_costs), (select count(*) from public.sku_excluded)));`);

const state = () =>
  q(DB, `select json_build_object(
    'products', (select coalesce(json_agg(json_build_object('id', id, 'name', name, 'code', code) order by name), '[]') from public.master_products),
    'costs', (select coalesce(json_agg(json_build_object('name', m.name, 'cost', c.cost) order by m.name), '[]') from public.master_costs c join public.master_products m on m.id = c.master_id),
    'links', (select coalesce(json_agg(json_build_object('sku', s.channel_sku, 'name', m.name, 'units', s.units_per_order) order by s.channel_sku), '[]') from public.sku_master s join public.master_products m on m.id = s.master_id),
    'excluded', (select coalesce(json_agg(channel_sku order by channel_sku), '[]') from public.sku_excluded));`);

/** The CSV the Download button gives: the same function the page uses, fed from the database. */
function download({ linkedOnly = false } = {}) {
  const products = q(DB, `select coalesce(json_agg(json_build_object('id', id, 'code', code, 'name', name)), '[]') from public.master_products;`);
  const links = q(DB, `select coalesce(json_agg(json_build_object('sku', channel_sku, 'masterId', master_id, 'units', units_per_order)), '[]') from public.sku_master;`);
  const rows = masterExportRows(products, links);
  return toCsv(MASTER_CSV_HEADERS, linkedOnly ? rows.filter((r) => r[2] !== "") : rows);
}

/** What the server action sends: the parsed file as rows. */
function rowsOf(csv) {
  const { rows, errors } = parseMasterCsv(csv);
  assert.deepEqual(errors, []);
  return masterUploadRows(rows);
}
const previewRows = (rows, uid = OWNER) => q(DB, asUser(uid) + `select public.replace_master_skus_preview(${J(rows)});`);
const confirmRows = (rows, fingerprint, uid = OWNER) => q(DB, asUser(uid) + `select public.replace_master_skus_confirm(${J(rows)}, ${T(fingerprint)});`);
const preview = (csv) => previewRows(rowsOf(csv));
/** Preview, then confirm with the preview's fingerprint: what the page does when the owner presses Replace. */
function upload(csv) {
  const rows = rowsOf(csv);
  const p = previewRows(rows);
  const done = confirmRows(rows, p.fingerprint);
  assert.equal(done.applied, true);
  for (const k of ["rows", "changes", "skus", "products", "costs", "excluded_restored"]) assert.deepEqual(done[k], p[k], `what was saved is what the preview showed (${k})`);
  return done;
}
/** The call must be refused with that message and must leave all four tables exactly as they were. */
function refused(fn, pattern, what) {
  const before = prints();
  assert.throws(fn, pattern, what);
  assert.deepEqual(prints(), before, `nothing was written (${what ?? pattern})`);
}
const HEAD = "master_code,master_name,channel_sku,units_per_order\n";

// ---------------------------------------------------------------------------------------------------------------
// FK-1: nothing is lost
// ---------------------------------------------------------------------------------------------------------------

test("download then upload changes nothing in products, costs, SKU links and removed SKUs", () => {
  seed();
  const before = prints();
  const csv = download();
  assert.ok(csv.includes("Spare Blade"), "the download now lists a product that has no SKU");
  const p = preview(csv);
  assert.equal(p.changes, 0, "the preview reports no change");
  assert.deepEqual(p.skus, { total: 7, added: 0, moved: 0, units_changed: 0, unchanged: 7, unlinked: 0 });
  assert.deepEqual(p.products, { before: 8, after: 8, added: 0, renamed: 0, codes_set: 0, names_kept: 0, left_without_sku: 0, without_sku_after: 4, removed: 0 });
  assert.deepEqual(p.costs, { before: 5, removed: 0 });
  assert.deepEqual(prints(), before, "a preview writes nothing");
  upload(csv);
  assert.deepEqual(prints(), before, "every column of every row in all four tables is the same after the upload");
  upload(download());
  assert.deepEqual(prints(), before, "and again");
});

test("download then upload changes nothing for names, codes and SKUs that start with an apostrophe and = + - @; a blank SKU cell links nothing", () => {
  seed();
  // Stored exactly like this: a real apostrophe first, then a character a spreadsheet would run.
  const odd = ["=", "+", "-", "@"].map((ch, i) => ({ id: `30000000-0000-0000-0000-00000000000${i + 1}`, code: `'${ch}C${i}`, name: `'${ch}Name ${i}`, sku: `'${ch}SKU${i}`, plain: `${ch}PLAIN${i}` }));
  exec(DB, odd.map((o) => `insert into public.master_products (id, name, code, kit_parts) values ('${o.id}', ${T(o.name)}, ${T(o.code)}, '[]');
    insert into public.sku_master (channel_sku, master_id, units_per_order) values (${T(o.sku)}, '${o.id}', 1), (${T(o.plain)}, '${o.id}', 2);`).join("\n"));
  const before = prints();
  const csv = download();
  const p = preview(csv);
  assert.equal(p.changes, 0, "the preview reports no change");
  assert.deepEqual(p.skus, { total: 15, added: 0, moved: 0, units_changed: 0, unchanged: 15, unlinked: 0 });
  upload(csv);
  assert.deepEqual(prints(), before, "every column of every row in all four tables is the same after the upload");

  // A tab, a non-breaking space or spaces in the SKU cell of a product line: no SKU, so no link.
  const blank = preview(`${csv}200-OLD,Old Name,\t,\n,Hand Made, ,\n180-LINT,Lint Machine,   ,\n`);
  assert.equal(blank.changes, 0, "three lines with a blank SKU cell change nothing");
  assert.deepEqual(blank.skus, p.skus, "and no SKU is added");
  assert.deepEqual(prints(), before);
});

test("FK-1 FIXED: a file with the linked SKUs only (the old download) keeps every product and every cost", () => {
  seed();
  const before = prints();
  const csv = download({ linkedOnly: true });
  assert.ok(!csv.includes("Spare Blade"));
  const done = upload(csv);
  assert.equal(done.products.removed, 0);
  assert.equal(done.costs.removed, 0);
  assert.equal(done.changes, 0);
  assert.deepEqual(prints(), before, "Spare Blade, its cost of 50 and everything else are untouched");
});

test("FK-1 FIXED: a product whose SKUs are all left out keeps its row, code and cost; the preview names it", () => {
  seed();
  const before = state();
  const csv = HEAD + "180-LINT,Lint Machine,LINT-1,1\n180-LINT,Lint Machine,LINT-2PC,2\n";
  const p = preview(csv);
  assert.deepEqual(p.skus, { total: 2, added: 0, moved: 0, units_changed: 0, unchanged: 2, unlinked: 5 });
  assert.equal(p.products.left_without_sku, 3);
  assert.deepEqual(p.lists.left_without_sku.sort(), ["Dash Thing", "Hand Made", "Old Name"]);
  assert.equal(p.products.removed, 0);
  assert.equal(p.changes, 5);
  upload(csv);
  const now = state();
  assert.deepEqual(now.products, before.products, "all 8 products are still there, same ids, names and codes");
  assert.deepEqual(now.costs, before.costs, "all 5 costs are still there");
  assert.deepEqual(now.links.map((l) => l.sku), ["LINT-1", "LINT-2PC"]);
});

test("a product is removed only when it has no cost, no code, no SKU, is not a kit or kit part and is not in the file; the preview names it", () => {
  seed();
  exec(DB, `insert into public.master_products (name) values ('Loose End');`);
  const costs = prints().costs;
  // Listed in the file (a product line with no SKU): kept.
  const full = download();
  assert.ok(full.includes("Loose End"));
  assert.equal(preview(full).products.removed, 0);
  // Not in the file: removed, counted and named. Every costed or coded product stays.
  const p = preview(download({ linkedOnly: true }));
  assert.equal(p.products.removed, 1);
  assert.deepEqual(p.lists.removed_products, ["Loose End"]);
  assert.equal(p.costs.removed, 0);
  assert.equal(p.changes, 1);
  const done = upload(download({ linkedOnly: true }));
  assert.equal(done.products.after, 8);
  const names = state().products.map((x) => x.name);
  assert.ok(!names.includes("Loose End"));
  for (const keep of ["Spare Blade", "Costed No Code", "Combo", "Combo Part"]) assert.ok(names.includes(keep), `${keep} is kept`);
  assert.equal(prints().costs, costs, "no cost row changed");
});

test("cost rows can never be removed by an upload: if anything would touch one, the whole upload is undone", () => {
  seed();
  // A deliberately harmful trigger, standing in for any future mistake: unlinking a SKU deletes its product's cost.
  exec(DB, `
    create function public.t_harm() returns trigger language plpgsql security definer set search_path = '' as $f$
    begin delete from public.master_costs where master_id = old.master_id; return old; end $f$;
    create trigger t_harm after delete on public.sku_master for each row execute function public.t_harm();`);
  const rows = rowsOf(HEAD + "180-LINT,Lint Machine,LINT-1,1\n180-LINT,Lint Machine,LINT-2PC,2\n");
  const p = previewRows(rows);
  refused(() => confirmRows(rows, p.fingerprint), /cost prices would change/, "the guard inside the function");
});

test("kits and their parts are kept, as before", () => {
  seed();
  upload(download({ linkedOnly: true }));
  const names = state().products.map((x) => x.name);
  assert.ok(names.includes("Combo") && names.includes("Combo Part"));
});

// ---------------------------------------------------------------------------------------------------------------
// FK-2: products are found by code first
// ---------------------------------------------------------------------------------------------------------------

test("FK-2 FIXED: a new name on a line with a known code renames the product in place: same id, code and cost", () => {
  seed();
  const csv = download().replace("Old Name", "New Name");
  const p = preview(csv);
  assert.equal(p.products.renamed, 1);
  assert.deepEqual(p.lists.renamed, [{ from: "Old Name", to: "New Name", code: "200-OLD" }]);
  assert.equal(p.products.added, 0);
  assert.equal(p.changes, 1);
  upload(csv);
  const now = state();
  assert.deepEqual(now.products.find((x) => x.id === P.old), { id: P.old, name: "New Name", code: "200-OLD" });
  assert.equal(now.products.length, 8, "no extra product row");
  assert.deepEqual(now.costs.find((c) => c.name === "New Name"), { name: "New Name", cost: 70 });
  assert.deepEqual(now.links.find((l) => l.sku === "OLD-1"), { sku: "OLD-1", name: "New Name", units: 1 });
});

test("a product the inventory system lists keeps the inventory name; the preview says so and nothing changes", () => {
  seed();
  const before = prints();
  const csv = download().replaceAll("Lint Machine", "Lint Roller");
  const p = preview(csv);
  assert.equal(p.products.renamed, 0);
  assert.equal(p.products.names_kept, 1);
  assert.deepEqual(p.lists.names_kept, [{ code: "180-LINT", file: "Lint Roller", kept: "Lint Machine" }]);
  assert.equal(p.changes, 0);
  upload(csv);
  assert.deepEqual(prints(), before);
});

test("after an upload the next inventory sync adds no duplicate product", () => {
  seed();
  upload(download().replace("Old Name", "New Name"));
  const before = state().products;
  q(DB, asService + `select public.inventory_sync_save(${J([
    { code: "180-LINT", name: "Lint Machine", wid: WH, pieces: 5 },
    { code: "190-BLADE", name: "Spare Blade", wid: WH, pieces: 7 },
    { code: "200-OLD", name: "Old Name", wid: WH, pieces: 3 },
  ])});`);
  const now = state();
  assert.equal(now.products.length, before.length, "still 8 products");
  assert.equal(now.products.filter((x) => x.code === "200-OLD").length, 1);
  assert.equal(now.products.find((x) => x.code === "200-OLD").id, P.old, "the same row holds the code");
  assert.equal(now.costs.length, 5);
});

test("a file can add a product, set a missing code, link, move and re-count SKUs, and put a removed SKU back; counts are true", () => {
  seed();
  const csv = HEAD + [
    "180-LINT,Lint Machine,LINT-1,1", // unchanged
    "180-LINT,Lint Machine,LINT-2PC,3", // units 2 -> 3
    "180-LINT,Lint Machine,OLD-1,1", // moved from Old Name
    "190-BLADE,Spare Blade,BLADE-1,1", // a first SKU for an unlinked product
    "220-HAND,Hand Made, HM-1,1", // sets the missing code
    ",Hand Made,hm-1x,1",
    ",Hand Made,HM-1X,3",
    "210-DASH,Dash Thing,'-DASH1,1",
    "230-NEW,Brand New,NEW-1,2", // a new product
    "230-NEW,Brand New,GONE-1,1", // was removed from the checks
    "200-OLD,Old Name,,", // kept without a SKU
  ].join("\n") + "\n";
  const p = preview(csv);
  assert.deepEqual(p.skus, { total: 10, added: 3, moved: 1, units_changed: 1, unchanged: 5, unlinked: 0 });
  assert.deepEqual(p.products, { before: 8, after: 9, added: 1, renamed: 0, codes_set: 1, names_kept: 0, left_without_sku: 1, without_sku_after: 4, removed: 0 });
  assert.equal(p.excluded_restored, 1);
  assert.equal(p.changes, 3 + 1 + 1 + 1 + 1 + 1);
  assert.deepEqual(p.lists.added_products, ["Brand New"]);
  assert.deepEqual(p.lists.moved_skus, [{ sku: "OLD-1", from: "Old Name", to: "Lint Machine" }]);
  assert.deepEqual(p.lists.left_without_sku, ["Old Name"]);
  upload(csv);
  const now = state();
  assert.equal(now.products.find((x) => x.name === "Hand Made").code, "220-HAND");
  assert.equal(now.products.find((x) => x.name === "Brand New").code, "230-NEW");
  assert.deepEqual(now.links.find((l) => l.sku === "OLD-1"), { sku: "OLD-1", name: "Lint Machine", units: 1 });
  assert.deepEqual(now.links.find((l) => l.sku === "LINT-2PC"), { sku: "LINT-2PC", name: "Lint Machine", units: 3 });
  assert.deepEqual(now.links.find((l) => l.sku === "GONE-1"), { sku: "GONE-1", name: "Brand New", units: 1 });
  assert.deepEqual(now.excluded, []);
  assert.equal(now.costs.length, 5, "all costs kept");
});

// ---------------------------------------------------------------------------------------------------------------
// Unsafe files are refused whole
// ---------------------------------------------------------------------------------------------------------------

test("conflicting, ambiguous or malformed lines are refused and nothing is written", () => {
  seed();
  const base = rowsOf(download());
  const tryRows = (rows) => () => previewRows(rows);
  const tryConfirm = (rows) => () => confirmRows(rows, "0".repeat(32));
  const cases = [
    [[...base, { master: "Old Name", sku: "X-1", code: "180-LINT" }], /code 180-LINT belongs to "Lint Machine"/, "a code of one product with the name of another"],
    [[...base, { master: "Lint Machine", sku: "X-1", code: "999-OTHER" }], /never changes a code/, "a different code for a product that has one"],
    [[...base, { master: "lint  machine", sku: "X-1" }], /capital letters or spaces/, "a name that differs from an existing one only in case or spacing"],
    [[...base, { master: "Fresh", sku: "X-1" }, { master: "FRESH", sku: "X-2" }], /capital letters or spaces/, "two new names that differ only in case"],
    [[...base, { master: "Fresh", sku: "X-1", code: "A-1" }, { master: "Fresh", sku: "X-2", code: "A-2" }], /two different codes/, "one new product with two codes"],
    [[...base, { master: "Fresh", sku: "X-1", code: "A-1" }, { master: "Other", sku: "X-2", code: "A-1" }], /two different products/, "one new code under two new products"],
    [[...base, { master: "", sku: "X-1", code: "NOPE" }], /needs a name/, "an unknown code with no name"],
    [[...base, { master: "Hand Made", sku: "X-1", code: "A-1" }, { master: "Hand Made", sku: "X-2", code: "A-2" }], /two different codes/, "two codes for one existing product"],
    [[...base, { master: "Hand Made", sku: "X-1", code: "A-1" }, { master: "Costed No Code", sku: "X-2", code: "A-1" }], /two products would have the code/, "one code for two existing products"],
    [[...base, { master: "Renamed One", sku: "X-1", code: "200-OLD" }, { master: "Renamed Two", sku: "X-2", code: "200-OLD" }], /two different names/, "two new names for one product"],
    [[...base, { master: "Hand Made", sku: "X-1", code: "200-OLD" }], /code 200-OLD belongs to "Old Name"/, "a rename onto another product's name"],
    [[...base, { master: "Old Name", sku: "LINT-1" }], /SKU "LINT-1" is listed under two products/, "one SKU under two products"],
    [[...base, { master: "Lint Machine", sku: "LINT-1", units: 4, code: "180-LINT" }], /SKU "LINT-1" is listed twice with different units/, "one SKU with two different units"],
    [[...base, { master: "Lint Machine", sku: "X-1", units: 0 }], /units/, "units of 0"],
    [[...base, { master: "Lint Machine", sku: "X-1", units: 1001 }], /units/, "units of 1001"],
    [[...base, { master: "Lint Machine", sku: "X-1", units: 1.5 }], /units/, "units of 1.5"],
    [[...base, { master: "Lint Machine", sku: "X-1", units: "2" }], /expected form/, "units as text"],
    [[...base, { master: "", sku: "X-1" }], /product name or code/, "no name and no code"],
    [[...base, { master: "x".repeat(201), sku: "X-1" }], /200 characters/, "a name that is too long"],
    [[...base, "not a row"], /expected form/, "a line that is not an object"],
    [[], /empty/, "an empty list"],
    [base.filter((r) => r.sku === ""), /no SKU lines/, "a file with products only, which would unlink every SKU"],
  ];
  for (const [rows, pattern, what] of cases) {
    refused(tryRows(rows), pattern, `preview: ${what}`);
    refused(tryConfirm(rows), pattern, `confirm: ${what}`);
  }
  refused(() => q(DB, asUser(OWNER) + `select public.replace_master_skus_preview('{"a":1}'::jsonb);`), /empty/, "not a list");
  refused(() => q(DB, asUser(OWNER) + `select public.replace_master_skus_preview(${J(Array.from({ length: 5001 }, (_, i) => ({ master: "A", sku: `S${i}` })))});`), /more than 5000/, "too many lines");
});

// ---------------------------------------------------------------------------------------------------------------
// Preview and confirm
// ---------------------------------------------------------------------------------------------------------------

test("confirm saves only what was previewed: a different file, a changed list or a missing fingerprint is refused", () => {
  seed();
  const a = rowsOf(HEAD + "180-LINT,Lint Machine,LINT-1,1\n");
  const b = rowsOf(HEAD + "180-LINT,Lint Machine,LINT-1,1\n180-LINT,Lint Machine,LINT-2PC,2\n");
  const pa = previewRows(a);
  assert.match(pa.fingerprint, /^[0-9a-f]{32}$/);
  assert.equal(previewRows(a).fingerprint, pa.fingerprint, "the same file against the same list gives the same fingerprint");
  assert.notEqual(previewRows(b).fingerprint, pa.fingerprint, "another file gives another fingerprint");

  refused(() => confirmRows(b, pa.fingerprint), /changed after the preview/, "file B with the fingerprint of file A");
  refused(() => confirmRows(a, null), /preview/, "no fingerprint");
  refused(() => confirmRows(a, ""), /preview/, "an empty fingerprint");
  refused(() => confirmRows(a, "f".repeat(32)), /changed after the preview/, "a made-up fingerprint");

  // Someone changes the list between the preview and the confirm: a link, a cost, a removed SKU, a product.
  const changes = [
    asUser(ADMIN) + `select public.master_link_sku('EXTRA-1', '${P.lint}', 1);`,
    `update public.master_costs set cost = 101 where master_id = '${P.lint}';`,
    `insert into public.sku_excluded (channel_sku) values ('GONE-2');`,
    `insert into public.master_products (name) values ('Appeared Meanwhile');`,
  ];
  for (const change of changes) {
    const p = previewRows(a);
    exec(DB, change);
    refused(() => confirmRows(a, p.fingerprint), /changed after the preview/, `after: ${change.slice(-60)}`);
  }
  // A fresh preview of the same file is accepted, once.
  const fresh = previewRows(a);
  assert.equal(confirmRows(a, fresh.fingerprint).applied, true);
  refused(() => confirmRows(a, fresh.fingerprint), /changed after the preview/, "the same confirmation a second time, after the list changed");
});

test("the preview cannot write: it is a read-only function and leaves all four tables untouched", () => {
  seed();
  const before = prints();
  preview(HEAD + "180-LINT,Lint Machine,LINT-1,1\n230-NEW,Brand New,NEW-1,1\n");
  assert.deepEqual(prints(), before);
  const kinds = q(DB, `select json_object_agg(p.proname, p.provolatile) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname, p.proname) in (('public', 'replace_master_skus_preview'), ('private', 'master_upload_plan'), ('public', 'replace_master_skus_confirm'));`);
  assert.deepEqual(kinds, { replace_master_skus_preview: "s", master_upload_plan: "s", replace_master_skus_confirm: "v" }, "s = stable: PostgreSQL itself refuses a write inside it");
});

// ---------------------------------------------------------------------------------------------------------------
// Who may call what
// ---------------------------------------------------------------------------------------------------------------

test("owner only; nobody signed out; the working function is private; the old one-step upload is switched off", () => {
  seed();
  const rows = rowsOf(download());
  const fp = previewRows(rows).fingerprint;
  refused(() => previewRows(rows, ADMIN), /not allowed/, "an admin previews");
  refused(() => confirmRows(rows, fp, ADMIN), /not allowed/, "an admin confirms");
  refused(() => q(DB, asAnon + `select public.replace_master_skus_preview(${J(rows)});`), /permission denied/, "signed out, preview");
  refused(() => q(DB, asAnon + `select public.replace_master_skus_confirm(${J(rows)}, ${T(fp)});`), /permission denied/, "signed out, confirm");
  refused(() => q(DB, asService + `select public.replace_master_skus_confirm(${J(rows)}, ${T(fp)});`), /not allowed/, "the service key has no owner behind it");
  refused(() => q(DB, asUser(OWNER) + `select private.master_upload_plan(${J(rows)});`), /permission denied/, "the owner calls the private function directly");
  refused(() => q(DB, asUser(OWNER) + `select public.replace_master_skus(${J(rows)});`), /preview/, "the old one-step upload, as the owner");
  refused(() => q(DB, asUser(ADMIN) + `select public.replace_master_skus(${J(rows)});`), /not allowed/, "the old one-step upload, as an admin");

  const acl = q(DB, `select json_object_agg(p.proname, json_build_object(
      'definer', p.prosecdef, 'path', coalesce(array_to_string(p.proconfig, ';'), ''), 'owner', pg_get_userbyid(p.proowner) = current_user,
      'public', has_function_privilege('public', p.oid, 'execute'), 'anon', has_function_privilege('anon', p.oid, 'execute'),
      'authenticated', has_function_privilege('authenticated', p.oid, 'execute')))
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname, p.proname) in (('public', 'replace_master_skus_preview'), ('public', 'replace_master_skus_confirm'), ('public', 'replace_master_skus'), ('private', 'master_upload_plan'));`);
  const open = { definer: true, path: 'search_path=""', owner: true, public: false, anon: false, authenticated: true };
  assert.deepEqual(acl, {
    replace_master_skus_preview: open,
    replace_master_skus_confirm: open,
    replace_master_skus: open,
    master_upload_plan: { ...open, authenticated: false },
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The migration and its rollback
// ---------------------------------------------------------------------------------------------------------------

test("the migration can be run twice, and the rollback puts the old function back exactly and removes the new ones", { skip: !existsSync(ROLLBACK) && "rollback file not found" }, () => {
  seed();
  const before = prints();
  const bodies = () =>
    q(DB, `select coalesce(json_object_agg(n.nspname || '.' || p.proname, md5(replace(p.prosrc, E'\\r', ''))), '{}') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname, p.proname) in (('public', 'replace_master_skus'), ('public', 'replace_master_skus_preview'), ('public', 'replace_master_skus_confirm'), ('private', 'master_upload_plan'));`);
  const migrated = bodies();
  assert.equal(Object.keys(migrated).length, 4);
  assert.ok(migrationFiles().includes(MIGRATION));
  const sql = readFileSync(join(MIGRATIONS, MIGRATION), "utf8");

  exec(DB, sql); // a second run changes nothing
  assert.deepEqual(bodies(), migrated);

  exec(DB, readFileSync(ROLLBACK, "utf8"));
  assert.deepEqual(bodies(), { "public.replace_master_skus": OLD_BODY_MD5 }, "only the old function is left, with its old body");
  assert.deepEqual(prints(), before, "the rollback touches no row");
  // The old function works again (and is as unsafe as before: this is what the rollback brings back).
  const old = q(DB, asUser(OWNER) + `select public.replace_master_skus(${J(rowsOf(download({ linkedOnly: true })).map(({ master, sku, units, code }) => ({ master, sku, units, code })))});`);
  assert.equal(old.removed, 0);
  assert.ok(!state().products.some((x) => x.name === "Spare Blade"), "old behaviour: the unlinked product is deleted again");
  exec(DB, readFileSync(ROLLBACK, "utf8")); // the rollback can be run twice too

  exec(DB, sql); // and the migration can be applied again after a rollback
  assert.deepEqual(bodies(), migrated);
  assert.equal(preview(download()).changes, 0);
});
