"use server";

import { revalidatePath } from "next/cache";
import { getActiveUser } from "@/lib/auth";
import { masterPlanSummary, masterUploadRows, parseMasterCsv, readMasterPlan, type MasterRow, type MasterUploadPlan } from "@/lib/master-csv";
import { createClient } from "@/lib/supabase/server";
import type { ActionResult } from "@/lib/types";
import { fieldErrors, settingsSchema } from "@/lib/validation";
import { dbError, NOT_SIGNED_IN } from "@/server/action-helpers";
import { clearShortCache } from "@/server/short-cache";

/** The thresholds on the Stock page. Owner only; the database checks that too. */
export async function saveSettings(input: unknown): Promise<ActionResult> {
  const user = await getActiveUser();
  if (!user) return NOT_SIGNED_IN;
  if (user.role !== "owner") return { ok: false, message: "Only the owner can change settings." };

  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }

  const supabase = await createClient();
  for (const [key, raw] of Object.entries(parsed.data)) {
    // A blank target is saved as an empty string: the column is not null, and JSON null would arrive as SQL null.
    const value = raw === null ? "" : raw;
    const { data, error } = await supabase
      .from("app_settings")
      .update({ value, updated_at: new Date().toISOString(), updated_by: user.id })
      .eq("key", key)
      .select("key");
    if (error) return dbError(error, "save the settings");
    if (!data.length) return { ok: false, message: "That setting does not exist. Ask the developer." };
  }

  revalidatePath("/", "layout");
  return { ok: true, message: "Settings saved" };
}

/** Switches Money (Phase 6) on or off. Owner only; the database checks that too. */
export async function setMoneyEnabled(enabled: unknown): Promise<ActionResult> {
  const user = await getActiveUser();
  if (!user) return NOT_SIGNED_IN;
  if (user.role !== "owner") return { ok: false, message: "Only the owner can change settings." };
  if (typeof enabled !== "boolean") return { ok: false, message: "That was not understood." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("app_settings")
    .update({ value: enabled, updated_at: new Date().toISOString(), updated_by: user.id })
    .eq("key", "money_enabled")
    .select("key");
  if (error) return dbError(error, "change Money");
  if (!data.length) return { ok: false, message: "The Money switch is missing. Ask the developer." };
  revalidatePath("/", "layout");
  return { ok: true, message: enabled ? "Money is on" : "Money is off" };
}

// "Upload CSV" on Master SKUs REPLACES the SKU links with the file. It works in two steps so that nothing is saved
// unseen: previewMasterSkus says exactly what the file would change and saves nothing; confirmMasterSkus saves it.
// Both read the same CSV text the same way, and the database refuses the confirm unless the file and the list are
// still exactly what the preview saw (the fingerprint). Owner only; the database checks that too.

/** The CSV text as the rows the database functions read, or the reason it cannot be used. */
async function masterUploadInput(csv: unknown): Promise<{ ok: true; rows: MasterRow[] } | { ok: false; result: ActionResult<never> }> {
  const user = await getActiveUser();
  if (!user) return { ok: false, result: NOT_SIGNED_IN };
  const no = (message: string) => ({ ok: false as const, result: { ok: false as const, message } });
  if (user.role !== "owner") return no("Only the owner can upload the master SKU list.");
  if (typeof csv !== "string" || csv.length === 0) return no("Choose a CSV file first.");
  if (csv.length > 1_000_000) return no("That file is too big (over 1 MB). The list should be a few hundred lines.");

  const { rows, errors } = parseMasterCsv(csv);
  if (errors.length) return no(`Nothing was changed. ${errors.slice(0, 3).join(" ")}${errors.length > 3 ? ` (and ${errors.length - 3} more)` : ""}`);
  if (!rows.length) return no("Nothing was changed: the file has no lines under the header.");
  return { ok: true, rows: masterUploadRows(rows) };
}

/** The database's refusals are plain sentences written for the owner (error 22023, and the "nothing was saved" guards). */
function masterUploadError(error: { message: string; code?: string }, what: string): ActionResult<never> {
  if (error.code === "PGRST202") return { ok: false, message: "The upload is not switched on in the database yet. Ask the developer." };
  if (error.code === "22023" || (error.code === "P0001" && /nothing was saved$/.test(error.message))) {
    return { ok: false, message: `Nothing was changed: ${error.message}.` };
  }
  return dbError(error, what);
}

/** Step 1: what the file would change. Saves nothing (the database function is read-only). */
export async function previewMasterSkus(csv: unknown): Promise<ActionResult<MasterUploadPlan>> {
  const input = await masterUploadInput(csv);
  if (!input.ok) return input.result;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("replace_master_skus_preview", { p_rows: input.rows });
  if (error) return masterUploadError(error, "check the master SKU file");
  const plan = readMasterPlan(data);
  if (!plan) return { ok: false, message: "Nothing was changed: the check gave no answer. Try again." };
  return { ok: true, message: plan.changes ? `This file would change: ${masterPlanSummary(plan)}.` : "This file matches the list: nothing would change.", data: plan };
}

/** Step 2: saves what the preview showed. `fingerprint` is the one the preview returned for this same file. */
export async function confirmMasterSkus(csv: unknown, fingerprint: unknown): Promise<ActionResult<MasterUploadPlan>> {
  const input = await masterUploadInput(csv);
  if (!input.ok) return input.result;
  if (typeof fingerprint !== "string" || !/^[0-9a-f]{32}$/.test(fingerprint)) return { ok: false, message: "Nothing was changed: check the file first, then confirm." };
  // The short cache (graphite-spec 10.2) is cleared at the end, so the next page shows what this changed.
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("replace_master_skus_confirm", { p_rows: input.rows, p_fingerprint: fingerprint });
    if (error) return masterUploadError(error, "replace the master SKU list");
    const plan = readMasterPlan(data);
    revalidatePath("/flipkart");
    if (!plan) return { ok: true, message: "Master SKU list saved." };
    return { ok: true, message: `Master SKU list saved: ${masterPlanSummary(plan)} (${plan.products.after} products, ${plan.costs.before} cost prices kept).`, data: plan };
  } finally {
    clearShortCache();
  }
}
