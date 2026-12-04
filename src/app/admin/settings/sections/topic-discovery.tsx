import { sql } from "drizzle-orm";
import { TopicDiscoveryCard } from "@/components/editorial/TopicDiscoveryCard";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { getDiscoverySettings } from "@/lib/editorial/discovery";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { getXCapabilities } from "@/lib/editorial/x-api";

/** Editorial calendar → Settings → Topic discovery (D-150): sources, X access, filters, Run now and the last runs. */
export default async function TopicDiscoverySection() {
  const db = await getDb();
  const [settings, caps, runs, tokenSet] = await Promise.all([
    getDiscoverySettings(),
    getXCapabilities(),
    db
      .execute(sql`select status, started_at::text as at, error, detail from seo_sync_jobs where job_type = 'editorial_discovery' order by started_at desc limit 5`)
      .then((r) => rowsOf<{ status: string; at: string; error: string | null; detail: { topics?: number; created?: number; updated?: number } | null }>(r))
      .catch(() => []),
    (async () => {
      const [{ effectiveEnv }, { xToken }] = await Promise.all([import("@/lib/runtime-settings"), import("@/lib/seo-intel/x-topics")]);
      return Boolean(xToken(await effectiveEnv({ fresh: true })));
    })().catch(() => false),
  ]);
  return (
    <TopicDiscoveryCard
      initial={settings}
      capabilities={caps}
      xTokenSet={tokenSet}
      timeZone={editorialTimeZone()}
      runs={runs.map((r) => ({ status: r.status, at: r.at, error: r.error, topics: r.detail?.topics ?? null, created: r.detail?.created ?? null, updated: r.detail?.updated ?? null }))}
    />
  );
}
