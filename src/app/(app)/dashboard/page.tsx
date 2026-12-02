import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DashboardBoard } from "@/components/dashboard/board";
import { requireUser } from "@/lib/auth";
import { loadDashboard } from "@/server/dashboard-data";
import { limitDbCalls } from "@/server/db-limit";

export const metadata: Metadata = { title: "Dashboard" };

/** The owner's dashboard: money, orders, expenses and alerts together. Owner only (it shows profit). */
export default async function DashboardPage() {
  // At most 4 database calls at once (src/server/db-limit.ts).
  await limitDbCalls(4);
  const user = await requireUser();
  if (user.role !== "owner") notFound();
  return <DashboardBoard d={await loadDashboard(user)} />;
}
