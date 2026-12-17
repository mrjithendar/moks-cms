import { z } from "zod";
import {
  approveInput,
  approvePublication,
  eventInput,
  evidenceReport,
  linkArticle,
  linkInput,
  prepareInput,
  preparePublication,
  publicationFiles,
  publicationView,
  recordPrEvent,
  submitInput,
  submitPublication,
  syncInput,
  syncPublication,
} from "@/lib/lab-experiments/publish/service";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.discriminatedUnion("action", [
  prepareInput.extend({ action: z.literal("prepare") }),
  approveInput.extend({ action: z.literal("approve") }),
  submitInput.extend({ action: z.literal("submit") }),
  eventInput.omit({ action: true }).extend({ action: z.literal("event"), event: eventInput.shape.action }),
  syncInput.extend({ action: z.literal("sync") }),
  linkInput.extend({ action: z.literal("link") }),
]);

/**
 * GET /api/admin/lab/experiments/:id/publication — the experiment's code publications (KAN-216, D-421): bundle digest,
 * file list, findings, approval, review branch, pull request, reviewed head, merge commit and linked article revision,
 * with the integration's repository and whether it is paused. `?publication=<id>` returns that bundle's files as checked.
 * `?report=<id>` downloads that publication's evidence report (D-433): one HTML file of MOKS-Labs branded copies, never
 * the private originals; when any evidence fails its check, 409 with the list of files to regenerate instead.
 * POST `{action: "prepare", runId, summaryId}` — builds and checks the bundle of a verified run (nothing leaves the CMS).
 * POST `{action: "approve", publicationId, digest}` — the owner approves exactly the reviewed bundle.
 * POST `{action: "submit", publicationId}` — confirms the repository and access, pushes the review branch, opens or
 * reuses the pull request. Missing access alerts the owner once and writes nothing.
 * POST `{action: "event", deliveryId, prNumber, event, merged, headSha, mergeSha?}` — applies a pull request event once.
 * POST `{action: "sync", publicationId}` — reads the pull request's state from GitHub and applies it.
 * POST `{action: "link", publicationId, postId, revisionId}` — links the merged commit to an article revision.
 */
export const GET = seoRoute<{ id: string }>("lab-publication", { mutating: false, rate: { max: 60, windowSeconds: 600 } }, async (req, ctx, { id }) => {
  const params = new URL(req.url).searchParams;
  const report = params.get("report");
  if (report && z.string().uuid().safeParse(report).success) {
    const r = await evidenceReport(ctx.actor, id, report);
    if (!r.ok) return json({ error: "Some evidence must be regenerated before the report can be made.", code: "lab_report_blocked", regenerate: r.regenerate }, 409);
    return new Response(r.html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Disposition": `attachment; filename="${r.filename}"`,
        "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex",
      },
    });
  }
  const pub = params.get("publication");
  if (pub && z.string().uuid().safeParse(pub).success) return json(await publicationFiles(id, pub));
  return json(await publicationView(id));
});

/** The body minus its action, which names the step and is not part of the step's own input. */
function withoutAction<T extends { action: string }>(parsed: T): Omit<T, "action"> {
  const rest: Partial<T> = { ...parsed };
  delete rest.action;
  return rest as Omit<T, "action">;
}

export const POST = seoRoute<{ id: string }>("lab-publication-write", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  const parsed = parse(body, ctx.body ?? {});
  switch (parsed.action) {
    case "prepare": {
      return json(await preparePublication(ctx.actor, id, withoutAction(parsed)));
    }
    case "approve": {
      return json({ publication: await approvePublication(ctx.actor, id, withoutAction(parsed)) });
    }
    case "submit": {
      return json(await submitPublication(ctx.actor, id, withoutAction(parsed)));
    }
    case "event": {
      const { event, ...rest } = withoutAction(parsed);
      return json(await recordPrEvent(ctx.actor, id, { ...rest, action: event }));
    }
    case "sync": {
      return json(await syncPublication(ctx.actor, id, withoutAction(parsed)));
    }
    case "link": {
      return json({ publication: await linkArticle(ctx.actor, id, withoutAction(parsed)) });
    }
  }
});
