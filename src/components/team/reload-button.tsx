"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { buttonClass } from "@/components/ui";

/** Asks the server for the page again, in place: what is typed or open elsewhere on the page stays. */
export function ReloadButton() {
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <button type="button" className={buttonClass("secondary")} disabled={busy} onClick={() => start(() => router.refresh())}>
      {busy ? "Loading…" : "Load again"}
    </button>
  );
}
