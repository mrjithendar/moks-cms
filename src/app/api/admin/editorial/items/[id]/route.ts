import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { automationActor, moveTo } from "@/lib/editorial/pipeline";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/editorial/items/{id} — `{action: "retry_images"}`: an item whose cover failed (or whose article images
 * failed) asks for them again: a new cover job when the post has none, and the article images and infographics that
 * were not made (sections that already have an image are skipped). The item goes back to "drafted" (D-155).
 */
export const POST = seoRoute<{ id: string }>("editorial-item", { mutating: true, rate: { max: 30, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  parse(z.object({ action: z.literal("retry_images") }), ctx.body ?? {});
  const db = await getDb();
  const [item] = rowsOf<{ post_id: string | null; title: string; owner_id: string | null; pipeline_state: string; featured: boolean | null; description: string | null; ptitle: string | null }>(
    await db.execute(sql`select c.post_id, c.title, c.owner_id, c.pipeline_state, (p.featured_image is not null) as featured, p.description, p.title as ptitle from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null where c.id = ${id} and c.status <> 'dropped'`),
  );
  if (!item?.post_id) throw new SeoApiError("This item has no draft post yet.", 409, "conflict");
  if (!["image_generation_failed", "images_generated", "ready_for_review", "content_validated", "validation_failed"].includes(item.pipeline_state)) throw new SeoApiError("Images can be retried once the draft is written and its images were tried.", 409, "conflict");
  const actor = { ...(await automationActor(db, [item.owner_id])), label: ctx.actor.label };
  // A draft written from a research brief (D-179): its failed images (seo_draft_images) get new jobs.
  const [topic] = rowsOf<{ id: string }>(
    await db.execute(sql`select id from seo_drafts where calendar_id = ${id} and kind = 'new_article' and research_id is not null
      and id = (select id from seo_drafts where calendar_id = ${id} and kind = 'new_article' order by created_at desc limit 1)`),
  );
  if (topic) {
    const { retryDraftImages } = await import("@/lib/editorial/draft-images");
    const { requested } = await retryDraftImages(id, { draftId: topic.id, db, actor });
    await moveTo(id, "article_drafted", { actor: ctx.actor.label, db, note: requested ? `Images asked for again (${requested}).` : "Images checked again." });
    await ctx.audit("item.retry_images", id, { draftId: topic.id, requested });
    return json({ ok: true, requested });
  }
  if (!item.featured) {
    const [{ createJob }, { defaultPrompt, simpleRequest }] = await Promise.all([import("@/lib/media-gen/jobs"), import("@/lib/media-gen/simple")]);
    try {
      await createJob({ kind: "person", actor }, simpleRequest(defaultPrompt(item.ptitle ?? item.title, item.description ?? ""), null, { purpose: "featured", postId: item.post_id }), { sitePrompt: true });
    } catch (err) {
      // Not requested (no image model, a budget, LiteLLM unset): say why and leave the item where it is.
      throw new SeoApiError(`The cover could not be requested: ${err instanceof Error ? err.message : String(err)}`.slice(0, 400), 422, "not_requested");
    }
  }
  // Re-requested on the next tick: sections that now hold an image are not chosen again.
  await db.execute(sql`update seo_editorial_calendar set brief = brief - 'images', updated_at = now() where id = ${id}`);
  await moveTo(id, "article_drafted", { actor: ctx.actor.label, db, note: "Images asked for again." });
  await ctx.audit("item.retry_images", id, { cover: !item.featured });
  return json({ ok: true });
});
