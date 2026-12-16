import { json, seoRoute } from "@/lib/seo-intel/http";
import { listSkillVersions } from "@/lib/seo-agent/skills";

export const dynamic = "force-dynamic";

/** GET ?before=&limit= — a skill's stored versions, newest first, a page at a time (KAN-183, D-393). */
export const GET = seoRoute<{ id: string }>("skill-versions", {}, async (_req, ctx, p) => {
  const num = (k: string) => {
    const v = ctx.query.get(k);
    return v && /^\d{1,9}$/.test(v) ? Number(v) : undefined;
  };
  const { items, next } = await listSkillVersions(p.id, { before: num("before"), limit: num("limit") });
  return json({ items, next });
});
