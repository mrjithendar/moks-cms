import { z } from "zod";
import { invalidateStaleApprovals } from "@/lib/lab-cloud/approvals";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/lab/cloud/approvals/invalidate-stale `{reason}` — rollback step (KAN-209, D-414): invalidates every
 * open approval made under another policy version than the active one or for an account that is not enabled.
 * Admins only; audit-logged.
 */
export const POST = seoRoute("lab-cloud-plan-invalidate-stale", { mutating: true, rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(300) }).strict(), ctx.body ?? {});
  return json({ invalidated: await invalidateStaleApprovals(ctx.actor, reason) });
});
