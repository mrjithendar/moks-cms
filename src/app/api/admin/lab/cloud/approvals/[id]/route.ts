import { approvalActionInput, approvePlan, invalidateApproval } from "@/lib/lab-cloud/approvals";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/admin/lab/cloud/approvals/:id — `{action: "approve", ttlMinutes?}` (5 to 1440, default 60) approves a
 * pending plan; refused (422) for the plan's author, under another policy version or for an account not enabled.
 * `{action: "invalidate", reason}` withdraws a pending or approved plan. Admins only; audit-logged (KAN-209, D-414).
 */
export const PATCH = seoRoute<{ id: string }>("lab-cloud-plan-decide", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  const input = parse(approvalActionInput, ctx.body ?? {});
  const approval = input.action === "approve" ? await approvePlan(ctx.actor, id, input.ttlMinutes) : await invalidateApproval(ctx.actor, id, input.reason);
  return json({ approval });
});
