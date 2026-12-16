import { createInput, LAB_NODE_SELECTOR, LAB_TOLERATION } from "@/lib/lab-targets/model";
import { createTarget, discover, listTargets } from "@/lib/lab-targets/store";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/lab/targets — the Lab execution targets (KAN-192, D-406) and what the Lab Manager discovers of linux-lab
 * from the Kubernetes API now (KAN-203: no registration, no polling): {targets, policy, discovery, discoveryError}.
 * Credential references are never returned. POST records a target for later (external Linux or Windows), disabled
 * and unsupported; only linux-lab can run Lab Jobs. Admins only; audit-logged (lab.target.*).
 */
export const GET = seoRoute("lab-targets", {}, async () => {
  const [targets, found] = await Promise.all([listTargets(), discover()]);
  return json({ targets, policy: { nodeSelector: LAB_NODE_SELECTOR, toleration: LAB_TOLERATION, fallback: false }, discovery: found.discovery, discoveryError: found.error });
});

export const POST = seoRoute("lab-targets-create", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => {
  const input = parse(createInput, ctx.body ?? {});
  return json({ target: await createTarget(ctx.actor, input) }, 201);
});
