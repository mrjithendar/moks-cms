import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ModuleGate } from "@/components/admin/ModuleGate";
import { requireRole } from "@/lib/session";

export const metadata: Metadata = { title: { default: "CrewAI console", template: "%s · CrewAI console · Admin" }, robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * /admin/crewai/*: the SEO agent's flows, runs and logs (admins; a demo account reads only, authors are sent away).
 * History is read from the database, so it shows even while the agent is off; starting or cancelling a run needs it.
 * The notices about the agent being off or run history needing a migration are drawn on the overview alone, and only
 * when something is wrong (UI plan phase 5, D-337): above every console page they pushed each page down a screen on a
 * phone, and an "Agent online" line told the reader nothing they needed.
 */
export default async function CrewaiLayout({ children }: { children: ReactNode }) {
  await requireRole("admin");
  return (
    <ModuleGate module="seo-agent">
      <div>{children}</div>
    </ModuleGate>
  );
}
