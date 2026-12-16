import { probeTarget } from "@/lib/lab-targets/store";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/admin/lab/targets/:id/probe — probe a Lab target (KAN-192, KAN-203, D-406). linux-lab: the Lab Manager
 * reads its node from the Kubernetes API and runs one short sandbox Lab Job on it (same placement, no queue wait); the
 * health and the verified capabilities are stored. Any other target reports unsupported. Admins only; audit-logged
 * (lab.target.probe).
 */
export const POST = seoRoute<{ id: string }>("lab-target-probe", { mutating: true, rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  const { target, probe } = await probeTarget(ctx.actor, id);
  return json({ target, probe: probe ? { health: probe.health, checkedAt: probe.checked_at, probe: probe.probe } : null });
});
