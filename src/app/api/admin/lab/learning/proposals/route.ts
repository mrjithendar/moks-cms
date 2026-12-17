import { z } from "zod";
import { createProposal } from "@/lib/lab-learning/store";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.object({ problemKey: z.string().trim().regex(/^p-[0-9a-f]{16}$/, "problemKey: p-<16 hex>") }).strict();

/**
 * POST /api/admin/lab/learning/proposals `{problemKey}` — draft a recipe improvement proposal for one actionable problem
 * (KAN-218, D-423), linked to its failing runs, with a reproducer and the tests to add. Only with
 * LAB_LEARNING_SUGGESTIONS on (409 otherwise); 422 for a problem that is not actionable. The draft changes no recipe and
 * is never applied by code. Admins only; audit-logged (lab.learning.proposal.draft).
 */
export const POST = seoRoute("lab-learning-proposal", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => {
  const { problemKey } = parse(body, ctx.body ?? {});
  return json({ proposal: await createProposal(ctx.actor, problemKey) }, 201);
});
