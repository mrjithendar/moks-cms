import { mediaJson, mediaRoute } from "@/lib/media-gen/http";
import { createJob, listJobs } from "@/lib/media-gen/jobs";

export const dynamic = "force-dynamic";

/**
 * POST: validate and record a generation request, hand it to its runner and answer at once with the job (202). The
 * images are made in the background; follow the job with GET /api/admin/media-gen/jobs/{id}.
 */
export const POST = mediaRoute("media generation job", { mutating: true }, async (req, actor) => {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return mediaJson({ error: "Bad request." }, 400);
  const r = await createJob({ kind: "person", actor }, body);
  return mediaJson(r, r.existing ? 200 : 202);
});

/** GET: the job history (your own; an admin sees everyone's), optionally for one kind, article, page (pageSlug, D-143) or state. */
export const GET = mediaRoute("media generation history", {}, async (req, actor) => {
  const q = new URL(req.url).searchParams;
  return mediaJson({
    jobs: await listJobs(actor, { kind: q.get("kind") ?? undefined, postId: q.get("postId") ?? undefined, pageSlug: q.get("pageSlug") ?? undefined, status: q.get("status") ?? undefined, mine: q.get("mine") === "1", before: q.get("before") ?? undefined, limit: Number(q.get("limit")) || undefined }),
  });
});
