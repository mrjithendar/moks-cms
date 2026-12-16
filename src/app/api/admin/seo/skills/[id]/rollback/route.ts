import { json, seoRoute } from "@/lib/seo-intel/http";
import { rollbackSkill } from "@/lib/seo-agent/skills";

export const dynamic = "force-dynamic";

/**
 * POST {version, expectedVersion?, reason?} — roll a skill back to one of its stored versions (KAN-183, D-393): the
 * earlier text becomes a new version, audited as seo.skill.rollback. A run already going on keeps the version it
 * loaded; the next run gets this one.
 */
export const POST = seoRoute<{ id: string }>("skill-rollback", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx, p) =>
  json(await rollbackSkill(ctx.actor, p.id, ctx.body ?? {})),
);
