import { getDb } from "@/db";
import { maintenanceForPost, maintenanceHold, refreshReleases, scanPost } from "@/lib/editorial/maintenance";
import { json, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/posts/{id}/maintenance — Check now (D-356): the published article's dependency inventory, the
 * registries' latest releases of its pinned packages (at most 10 lookups), its signals, correction and status, as the
 * daily content maintenance does. Nothing in the article changes; a correction only ever becomes a draft for review.
 * Admins only, audited. Under the emergency control's Drain or Stop it waits (409 held, D-439): nothing is scanned,
 * queued for the Lab or sent to review.
 */
export const POST = seoRoute<{ id: string }>("post-maintenance", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Post not found.", 404, "not_found");
  const held = await maintenanceHold();
  if (held) throw new SeoApiError(held, 409, "held");
  const db = await getDb();
  const first = await scanPost(db, id);
  if (!first) throw new SeoApiError("Only a published article has content maintenance.", 409, "conflict");
  const { releaseVersionsCallback } = await import("@/lib/editorial/release-versions");
  const rel = await refreshReleases(
    db,
    async (q) => {
      const r = await releaseVersionsCallback({ ecosystem: q.ecosystem, name: q.name });
      return "latest" in r ? { latest: r.latest?.version ?? null } : null;
    },
    new Date(),
    10,
    id,
  );
  const out = await scanPost(db, id, { changed: rel.changed.has(id) });
  await ctx.audit("post.maintenance_check", id, { status: out?.status ?? null, lookups: rel.looked, requestedReverify: out?.requestedReverify ?? false });
  return json({ ok: true, maintenance: await maintenanceForPost(id, db) });
});
