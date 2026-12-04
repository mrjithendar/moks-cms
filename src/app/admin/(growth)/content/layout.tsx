import type { ReactNode } from "react";
import { ModuleGate } from "@/components/admin/ModuleGate";
import { ensureNewsDefaults } from "@/lib/news/service";

export const dynamic = "force-dynamic";

/**
 * /admin/content/*: content sources, topics, profiles & playground and content analytics, shared by every crew job
 * (they were the Newsroom's until 2026-11-21). Admin-only through the (growth) layout. Their navigation is the
 * Editorial calendar's (Settings → groups, or the SEO tab for Content analytics); the Newsroom-era tab strip above them
 * (ContentNav) was removed in D-166.
 */
export default async function ContentLayout({ children }: { children: ReactNode }) {
  await ensureNewsDefaults().catch(() => undefined);
  return (
    <ModuleGate module="seo-agent">
      {children}
    </ModuleGate>
  );
}
