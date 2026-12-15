import { warmupReady } from "@/lib/warm";

// Readiness probe target: 503 until this pod has rendered the site into its page cache after starting (lib/warm.ts),
// so a rolling release keeps visitors and admins on the old, warm pods meanwhile. Liveness stays on /api/health.
export const dynamic = "force-dynamic";

export function GET() {
  const ready = warmupReady();
  return Response.json({ ready }, { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
