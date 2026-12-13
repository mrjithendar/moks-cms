import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { json, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/editorial/readiness?id={calendar item}|postId={post}&mode=publish_now|schedule — the readiness checklist
 * (D-192) of a calendar post for the button that would publish or schedule it: the seven publication requirements, each
 * ok / waiting / blocked with the reasons, from publicationEligibility() in that mode with the signed-in admin as the
 * approver (their press is the approval). `{checklist: null}` for a post that is not on the calendar.
 */
export const GET = seoRoute("editorial-readiness", {}, async (req, ctx) => {
  const url = new URL(req.url);
  const id = url.searchParams.get("id");
  const postId = url.searchParams.get("postId");
  const mode = url.searchParams.get("mode") === "schedule" ? "schedule" : "publish_now";
  if ((id && !UUID.test(id)) || (postId && !UUID.test(postId)) || (!id && !postId)) throw new SeoApiError("Give a calendar item id or a post id.", 400, "bad_request");
  let calendarId = id;
  if (!calendarId) {
    const db = await getDb();
    const [item] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_editorial_calendar where post_id = ${postId} and status <> 'dropped' order by created_at desc limit 1`));
    if (!item) return json({ calendarId: null, checklist: null, request: null });
    calendarId = item.id;
  }
  const [{ publicationEligibility, readinessChecklist, canApprove }, { publishRequestOf }] = await Promise.all([import("@/lib/editorial/eligibility"), import("@/lib/editorial/publication")]);
  const elig = await publicationEligibility(calendarId, { mode, approver: canApprove(ctx.actor) ? ctx.actor : null });
  return json({ calendarId, checklist: readinessChecklist(elig, mode), request: await publishRequestOf(calendarId) });
});
