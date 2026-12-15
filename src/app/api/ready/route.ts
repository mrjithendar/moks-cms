import { pageCacheStats } from "@/lib/page-cache";
import { warmupReady } from "@/lib/warm";

// Readiness probe target: 503 until this pod has rendered the site into its page cache after starting (lib/warm.ts),
// so a rolling release keeps visitors and admins on the old, warm pods meanwhile. Liveness stays on /api/health.
// `sharedCache` is this pod's link to the shared page cache (D-329): "connected", or why it serves from memory only.
export const dynamic = "force-dynamic";

export function GET() {
  const ready = warmupReady();
  return Response.json({ ready, sharedCache: pageCacheStats().shared.state }, { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
