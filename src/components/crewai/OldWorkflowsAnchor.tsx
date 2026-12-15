"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { oldWorkflowsAnchorTarget } from "@/lib/legacy-ai-addresses";

/**
 * The Editorial workflows were a section of Flows from D-312 to D-317 (`/admin/crewai/flows#editorial-workflows`); a
 * bookmark of that anchor is sent on to their own page, with its query. The fragment never reaches the server, so the
 * Flows page draws this.
 */
export function OldWorkflowsAnchor() {
  const router = useRouter();
  useEffect(() => {
    const to = oldWorkflowsAnchorTarget(window.location.hash, window.location.search);
    if (to) router.replace(to);
  }, [router]);
  return null;
}
