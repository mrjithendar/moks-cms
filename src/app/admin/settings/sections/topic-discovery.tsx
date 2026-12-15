import { TopicDiscoveryCard } from "@/components/editorial/TopicDiscoveryCard";
import { getDb } from "@/db";
import { getDiscoveryConfig, sourceDue, sourceStates } from "@/lib/editorial/discovery";
import { DISCOVERY_SOURCES } from "@/lib/editorial/discovery-policy";
import { discoveryRuns } from "@/lib/editorial/overview";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { getXCapabilities } from "@/lib/editorial/x-api";

/** Editorial → Editorial Settings → Discovery → Topic Discovery (D-150, D-178): sources, rate limits and their state, X access, filters, Run now and the last runs. */
export default async function TopicDiscoverySection() {
  const now = new Date();
  const [{ settings, seedRefreshId }, caps, runs, tokenSet, states] = await Promise.all([
    getDiscoveryConfig(),
    getXCapabilities(),
    discoveryRuns(5).catch(() => []),
    (async () => {
      const [{ effectiveEnv }, { xToken }] = await Promise.all([import("@/lib/runtime-settings"), import("@/lib/seo-intel/x-topics")]);
      return Boolean(xToken(await effectiveEnv({ fresh: true })));
    })().catch(() => false),
    getDb()
      .then((db) => sourceStates(db))
      .catch(() => new Map()),
  ]);
  const sources = DISCOVERY_SOURCES.map((k) => ({ source: k, ...sourceDue(states.get(k), now, settings.intervals[k], k === "dataforseo" ? seedRefreshId : null), lastNote: states.get(k)?.last_note ?? null, lastFound: states.get(k)?.last_found ?? null }));
  return (
    <TopicDiscoveryCard
      initial={settings}
      capabilities={caps}
      xTokenSet={tokenSet}
      timeZone={editorialTimeZone()}
      runs={runs.map((r) => ({ status: r.status, at: r.at, error: r.error, topics: r.topics, created: r.created, updated: r.updated, notes: r.notes }))}
      sources={sources}
    />
  );
}
