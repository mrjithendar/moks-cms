import { z } from "zod";
import { liftQuarantine } from "@/lib/lab-cloud/reconciler";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/lab/cloud/accounts/:id/quarantine `{action: "lift", reason}` — lifts an account's quarantine after the cause (a
 * refused cleanup) is fixed (KAN-210, D-415). Admins only; audit-logged.
 */
export const POST = seoRoute<{ id: string }>("lab-cloud-quarantine-lift", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  const { reason } = parse(z.object({ action: z.literal("lift"), reason: z.string().trim().min(3).max(300) }).strict(), ctx.body ?? {});
  await liftQuarantine(ctx.actor, id, reason);
  return json({ ok: true });
});
