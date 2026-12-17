import { listApprovals, submitPlan, submitPlanInput } from "@/lib/lab-cloud/approvals";
import { ACTIVE_POLICY } from "@/lib/lab-cloud/infra-policy";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/lab/cloud/approvals — Lab infrastructure plan approvals (KAN-209, D-414), newest first, with each
 * plan's sanitised diff and the policy's reasons, and the active policy version.
 * POST `{accountId, region, experimentId, sourceDigest, plan, limits?, publicRoutes?}` submits a Terraform plan
 * (`terraform show -json`) as its author: it is evaluated at once and recorded pending (allowed) or denied with every
 * reason. The raw plan is not stored. Another person approves it. Admins only; audit-logged (lab.cloud.plan.*).
 */
export const GET = seoRoute("lab-cloud-approvals", {}, async () => json({ approvals: await listApprovals(), policyVersion: ACTIVE_POLICY.version }));

export const POST = seoRoute("lab-cloud-plan-submit", { mutating: true, rate: { max: 20, windowSeconds: 600 }, maxBody: 2_000_000 }, async (_req, ctx) => {
  const input = parse(submitPlanInput, ctx.body ?? {});
  const out = await submitPlan(ctx.actor, input);
  return json({ approval: out.approval }, 201);
});
