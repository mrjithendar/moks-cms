import { revalidatePath } from "next/cache";
import { z } from "zod";
import { listClaims, reviewClaims } from "@/lib/editorial/quality/claim-review";
import { CLAIM_VERDICTS } from "@/lib/editorial/quality/types";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const listQuery = z.object({
  runId: z.string().regex(UUID).nullish(),
  verdict: z.enum([...CLAIM_VERDICTS, "blocking"]).nullish(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

/**
 * GET /api/admin/editorial/quality/{calendarId}/claims?verdict=&limit=&offset=&runId= — the material claims of the
 * item's latest check run (or of runId), in reading order, each with its evidence, verdict and a person's decision;
 * paged on the server (limit ≤ 100), with counts by verdict (Phase 11, D-355).
 */
export const GET = seoRoute<{ id: string }>("editorial-quality-claims", { auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const q = parse(listQuery, Object.fromEntries(ctx.query));
  return json(await listClaims(id, { runId: q.runId ?? null, verdict: q.verdict ?? null, limit: q.limit, offset: q.offset }));
});

/**
 * POST /api/admin/editorial/quality/{calendarId}/claims {claimKeys, decision: "accepted" | "rejected" | "clear", note?}
 * — an admin signed in as themselves accepts claims (their word that they are true), rejects them (they are wrong:
 * approval waits for a fix; a note is required) or clears a decision. The claim checks are judged again at once.
 */
export const POST = seoRoute<{ id: string }>("editorial-quality-claims-post", { mutating: true, rate: { max: 60, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const b = parse(z.object({ claimKeys: z.array(z.string().regex(/^[0-9a-f]{32}$/)).min(1).max(100), decision: z.enum(["accepted", "rejected", "clear"]), note: z.string().max(1000).nullish() }), ctx.body ?? {});
  const r = await reviewClaims(id, ctx.actor, { claimKeys: b.claimKeys, decision: b.decision, note: b.note ?? null });
  revalidatePath("/admin/calendar");
  return json({ ok: true, ...r });
});
