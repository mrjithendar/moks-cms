import { TopicDiscoveryCard } from "@/components/editorial/TopicDiscoveryCard";
import { getDiscoverySettings } from "@/lib/editorial/discovery";
import { discoveryRuns } from "@/lib/editorial/overview";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { getXCapabilities } from "@/lib/editorial/x-api";

/** Editorial calendar → Settings → Topic discovery (D-150): sources, X access, filters, Run now and the last runs. */
export default async function TopicDiscoverySection() {
  const [settings, caps, runs, tokenSet] = await Promise.all([
    getDiscoverySettings(),
    getXCapabilities(),
    discoveryRuns(5).catch(() => []),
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
      runs={runs.map((r) => ({ status: r.status, at: r.at, error: r.error, topics: r.topics, created: r.created, updated: r.updated, notes: r.notes }))}
    />
  );
}
