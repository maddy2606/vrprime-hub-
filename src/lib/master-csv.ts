// Master products: one product (for example "Lint Machine", code "180-LINT") groups several channel SKUs, each with
// how many of the product one order of it uses (a 2pc listing = 2). Pure functions with relative imports only, so
// the seed script and the tests can load them.
//
// SKUs are kept exactly as written, spaces included: a SKU that starts or ends with a space is a real (wrong)
// listing, and only an exact spelling matches it. Matching a Flipkart SKU to its product is exact first, then the
// same letters in any case.

export type MasterRow = { master: string; sku: string; units?: number; code?: string };

export const MAX_MASTER_ROWS = 5000;
const MAX_LEN = 200;

/** Splits CSV text into rows of cells: quoted cells, doubled quotes, commas and new lines inside quotes, CRLF. */
export function splitCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

// The column names a file may use (lower case, spaces and dashes as underscores).
const NAME_COLS = ["master_name", "product", "product_name", "name", "master_sku_name"];
const CODE_COLS = ["master_code", "master_sku", "code", "master_sku_code"];
const SKU_COLS = ["channel_sku", "flipkart_sku", "sku", "listing_sku", "seller_sku"];
const UNITS_COLS = ["units_per_order", "units", "qty", "quantity", "pieces", "multiplier"];

const norm = (h: string) => h.trim().toLowerCase().replace(/[\s-]+/g, "_");
const find = (header: string[], names: string[]) => header.findIndex((h) => names.includes(h));

/** Which column holds what, or null when a column is missing. */
export function masterColumns(header: string[]): { name: number; code: number; sku: number; units: number } {
  const h = header.map(norm);
  return { name: find(h, NAME_COLS), code: find(h, CODE_COLS), sku: find(h, SKU_COLS), units: find(h, UNITS_COLS) };
}

/**
 * The Download CSV writes a leading apostrophe before text that starts with = + - @ (see csvCell), so a spreadsheet
 * does not run it as a formula. Reading takes that apostrophe off again, or the SKU "-SKU" would come back as "'-SKU".
 *
 * A value that itself starts with apostrophes and then one of those characters ("'-ODD") would look just like a
 * guarded one, so the download gives it one more apostrophe (guardLiteral) and reading always takes exactly one off:
 *   -SKU  is written '-SKU   and read back -SKU
 *   '-ODD is written ''-ODD  and read back '-ODD
 * Every other value, also one that starts with an apostrophe ("'PLAIN"), is written and read as it is.
 */
const GUARDED = /^'+[=+\-@\t\r]/;
const guardLiteral = (v: string) => (GUARDED.test(v) ? `'${v}` : v);
const unguard = (v: string) => (GUARDED.test(v) ? v.slice(1) : v);

/**
 * Reads a mapping table (the cells of a CSV or of an Excel sheet; the first row is the header). `fullList` is true
 * for the Upload CSV file, which must have the columns master_name and channel_sku; a product list for the import
 * needs only a name or a code column. A line may leave the SKU empty: it then only names a product (the download
 * writes such a line for every product that has no SKU). A SKU cell that holds only spaces, tabs or other blank
 * characters is an empty SKU too: the database would otherwise keep a tab as a real SKU and link it. A SKU with
 * anything else in it is kept exactly as written, spaces around it included. Every SKU may belong to one product
 * only, with one name, one code and one units per order; the same line twice is fine and counts once. Problems come
 * back as plain sentences with the line number, and nothing should be saved while there are any.
 */
export function parseMasterTable(lines: string[][], fullList = true): { rows: MasterRow[]; errors: string[] } {
  const errors: string[] = [];
  if (!lines.length) return { rows: [], errors: ["The file is empty."] };
  const col = masterColumns(lines[0]);
  if (col.name < 0 && col.code < 0) return { rows: [], errors: ["The first line must name the columns: master_name (or master_code) and channel_sku."] };
  if (fullList && (col.name < 0 || col.sku < 0)) return { rows: [], errors: ["The first line must have the column names master_name and channel_sku."] };
  if (lines.length - 1 > MAX_MASTER_ROWS) return { rows: [], errors: [`The file has more than ${MAX_MASTER_ROWS} lines.`] };

  const bySku = new Map<string, MasterRow>();
  const out: MasterRow[] = [];
  lines.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const master = col.name >= 0 ? unguard((cells[col.name] ?? "").trim()) : "";
    const code = col.code >= 0 ? unguard((cells[col.code] ?? "").trim()) : "";
    const skuCell = col.sku >= 0 ? unguard(cells[col.sku] ?? "") : "";
    const sku = skuCell.trim() === "" ? "" : skuCell; // only blank characters: no SKU
    const unitsText = col.units >= 0 ? (cells[col.units] ?? "").trim() : "";
    if (!master && !code && sku === "") return; // a blank line
    if (!master && !code) {
      errors.push(`Line ${line}: the master SKU name (or code) is empty.`);
      return;
    }
    if (master.length > MAX_LEN || sku.length > MAX_LEN || code.length > 60) {
      errors.push(`Line ${line}: longer than ${MAX_LEN} characters.`);
      return;
    }
    let units: number | undefined;
    if (unitsText !== "") {
      const n = Number(unitsText);
      if (!Number.isInteger(n) || n < 1 || n > 1000) {
        errors.push(`Line ${line}: units per order must be a whole number from 1 to 1000.`);
        return;
      }
      units = n;
    }
    const row: MasterRow = { master, sku, ...(units ? { units } : {}), ...(code ? { code } : {}) };
    if (sku === "") {
      out.push(row);
      return;
    }
    const seen = bySku.get(sku);
    if (!seen) {
      bySku.set(sku, row);
      out.push(row);
      return;
    }
    // The SKU is in the file already. The two lines must agree on the name, the code and the units; then the second
    // one adds nothing. Anything else is refused: neither line is dropped and neither code is picked.
    if (seen.master !== master) {
      errors.push(`Line ${line}: SKU "${sku}" is already under "${seen.master || seen.code}"; each SKU can belong to one product only.`);
    } else if ((seen.code ?? "") !== code) {
      const show = (c: string | undefined) => (c ? `"${c}"` : "no code");
      errors.push(`Line ${line}: SKU "${sku}" is listed twice with different master codes (${show(seen.code)} and ${show(code)}).`);
    } else if ((seen.units ?? 1) !== (units ?? 1)) {
      errors.push(`Line ${line}: SKU "${sku}" is listed twice with different units per order (${seen.units ?? 1} and ${units ?? 1}).`);
    }
  });
  return { rows: out, errors: errors.slice(0, 20) };
}

/** The full list from CSV text (master_name, channel_sku, and optionally units_per_order and master_code). */
export function parseMasterCsv(text: string): { rows: MasterRow[]; errors: string[] } {
  return parseMasterTable(splitCsv(text), true);
}

/** The columns of the Download CSV, which is also the file Upload CSV reads. */
export const MASTER_CSV_HEADERS = ["master_code", "master_name", "channel_sku", "units_per_order"];

/**
 * The lines of the Download CSV: one per linked SKU, and one with an empty SKU for every product that has none.
 * Listing every product is what makes "download, then upload" change nothing: a product missing from the file used
 * to be deleted together with its cost. Codes, names and SKUs go through guardLiteral, so that reading the file
 * gives back exactly what is stored.
 */
export function masterExportRows(
  products: { id: string; code: string | null; name: string }[],
  links: { sku: string; masterId: string; units: number }[],
): (string | number | null)[][] {
  const byId = new Map(products.map((p) => [p.id, p]));
  const linked = new Set<string>();
  const code = (p: { code: string | null }) => (p.code === null ? null : guardLiteral(p.code));
  const out: { key: string; sku: string; row: (string | number | null)[] }[] = [];
  for (const l of links) {
    const p = byId.get(l.masterId);
    if (!p) continue;
    linked.add(p.id);
    out.push({ key: p.code ?? p.name, sku: l.sku, row: [code(p), guardLiteral(p.name), guardLiteral(l.sku), l.units] });
  }
  for (const p of products) if (!linked.has(p.id)) out.push({ key: p.code ?? p.name, sku: "", row: [code(p), guardLiteral(p.name), "", ""] });
  return out.sort((a, b) => a.key.localeCompare(b.key) || a.sku.localeCompare(b.sku)).map((x) => x.row);
}

/** The parsed file as the rows the database functions read. The preview and the confirm both send exactly these. */
export function masterUploadRows(rows: MasterRow[]): MasterRow[] {
  return rows.map((r) => ({ master: r.master, sku: r.sku, ...(r.units ? { units: r.units } : {}), ...(r.code ? { code: r.code } : {}) }));
}

/**
 * What an Upload CSV would change, as the database works it out (replace_master_skus_preview) and, after saving, what
 * it did change (replace_master_skus_confirm). The lists are cut at 50 entries; the counts are complete.
 */
export type MasterUploadPlan = {
  rows: number;
  /** Everything that would change, added up. 0 means the file matches the list. */
  changes: number;
  /** Identifies this file against this state of the list. The confirm must send it back. */
  fingerprint: string;
  skus: { total: number; added: number; moved: number; unitsChanged: number; unchanged: number; unlinked: number };
  products: { before: number; after: number; added: number; renamed: number; codesSet: number; namesKept: number; leftWithoutSku: number; withoutSkuAfter: number; removed: number };
  costs: { before: number; removed: number };
  excludedRestored: number;
  lists: {
    addedProducts: string[];
    renamed: { from: string; to: string; code: string }[];
    namesKept: { code: string; file: string; kept: string }[];
    leftWithoutSku: string[];
    removedProducts: string[];
    unlinkedSkus: string[];
    movedSkus: { sku: string; from: string; to: string }[];
  };
};

/** Reads the database's answer. Null when it is not in the expected form (then nothing is shown or saved). */
export function readMasterPlan(value: unknown): MasterUploadPlan | null {
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const texts = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const items = (v: unknown) => (Array.isArray(v) ? v.map(obj) : []);
  const r = obj(value);
  const fingerprint = str(r.fingerprint);
  if (!/^[0-9a-f]{32}$/.test(fingerprint) || typeof r.changes !== "number") return null;
  const s = obj(r.skus);
  const p = obj(r.products);
  const c = obj(r.costs);
  const l = obj(r.lists);
  return {
    rows: num(r.rows),
    changes: num(r.changes),
    fingerprint,
    skus: { total: num(s.total), added: num(s.added), moved: num(s.moved), unitsChanged: num(s.units_changed), unchanged: num(s.unchanged), unlinked: num(s.unlinked) },
    products: {
      before: num(p.before),
      after: num(p.after),
      added: num(p.added),
      renamed: num(p.renamed),
      codesSet: num(p.codes_set),
      namesKept: num(p.names_kept),
      leftWithoutSku: num(p.left_without_sku),
      withoutSkuAfter: num(p.without_sku_after),
      removed: num(p.removed),
    },
    costs: { before: num(c.before), removed: num(c.removed) },
    excludedRestored: num(r.excluded_restored),
    lists: {
      addedProducts: texts(l.added_products),
      renamed: items(l.renamed).map((x) => ({ from: str(x.from), to: str(x.to), code: str(x.code) })),
      namesKept: items(l.names_kept).map((x) => ({ code: str(x.code), file: str(x.file), kept: str(x.kept) })),
      leftWithoutSku: texts(l.left_without_sku),
      removedProducts: texts(l.removed_products),
      unlinkedSkus: texts(l.unlinked_skus),
      movedSkus: items(l.moved_skus).map((x) => ({ sku: str(x.sku), from: str(x.from), to: str(x.to) })),
    },
  };
}

/** One sentence saying what a plan changes ("3 SKUs added, 1 moved, ..."), or that it changes nothing. */
export function masterPlanSummary(plan: MasterUploadPlan): string {
  const n = (count: number, one: string, many = `${one}s`) => (count ? [`${count} ${count === 1 ? one : many}`] : []);
  const parts = [
    ...n(plan.skus.added, "SKU added", "SKUs added"),
    ...n(plan.skus.moved, "SKU moved", "SKUs moved"),
    ...n(plan.skus.unitsChanged, "SKU with new units per order", "SKUs with new units per order"),
    ...n(plan.skus.unlinked, "SKU unlinked", "SKUs unlinked"),
    ...n(plan.products.added, "product added", "products added"),
    ...n(plan.products.renamed, "product renamed", "products renamed"),
    ...n(plan.products.codesSet, "code set", "codes set"),
    ...n(plan.products.removed, "product removed", "products removed"),
    ...n(plan.excludedRestored, "removed SKU put back", "removed SKUs put back"),
  ];
  return parts.length ? parts.join(", ") : "nothing changes";
}

export type MasterMatch = { master: string; units: number };

/**
 * Finds a SKU's product and units per order: the exact spelling first, then the same letters in any case. A
 * case-insensitive spelling that two different products share is ambiguous and matches nothing.
 */
export function masterLookup(rows: MasterRow[]): (sku: string) => MasterMatch | null {
  const exact = new Map<string, MasterMatch>();
  const folded = new Map<string, MasterMatch | null>();
  for (const r of rows) {
    const m = { master: r.master, units: r.units ?? 1 };
    exact.set(r.sku, m);
    const k = r.sku.toLowerCase();
    const cur = folded.get(k);
    folded.set(k, cur === undefined || (cur !== null && cur.master === r.master) ? (cur ?? m) : null);
  }
  return (sku) => exact.get(sku) ?? folded.get(sku.toLowerCase()) ?? null;
}

/** A SKU reduced for comparing: lower case, channel prefixes (Shopsy_, SH_, S_) and punctuation removed. */
export function skuStem(sku: string): string {
  return sku
    .trim()
    .toLowerCase()
    .replace(/^(shopsy|sh|s)[_-]/, "")
    .replace(/[^a-z0-9]/g, "");
}

/**
 * A guess for an unlinked SKU: the product of the linked SKU that looks most like it (same stem, or the longest
 * shared start of at least 5 characters covering most of both). Null when nothing is close. Only a suggestion:
 * the page shows it filled in for a person to check before saving.
 */
export function suggestMaster(sku: string, rows: MasterRow[]): string | null {
  const stem = skuStem(sku);
  if (stem.length < 3) return null;
  let best: { master: string; score: number } | null = null;
  for (const r of rows) {
    const other = skuStem(r.sku);
    if (!other) continue;
    let n = 0;
    while (n < stem.length && n < other.length && stem[n] === other[n]) n++;
    const score = other === stem ? 1000 : n >= 5 && n >= 0.7 * Math.min(stem.length, other.length) ? n : 0;
    if (score > 0 && (!best || score > best.score)) best = { master: r.master, score };
  }
  return best?.master ?? null;
}
