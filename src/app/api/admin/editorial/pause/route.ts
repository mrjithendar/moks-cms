import { revalidatePath } from "next/cache";
import { z } from "zod";
import { setPaused } from "@/lib/editorial/settings";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/editorial/pause — the emergency stop for automatic publishing (D-148), from the calendar.
 * `{ paused: true, reason? }` stops it at once: nothing is scheduled automatically and automation-scheduled posts are
 * not published when due. `{ paused: false }` resumes; held posts are checked again before they go out. Audit-logged.
 */
export const POST = seoRoute("editorial-pause", { mutating: true, rate: { max: 30, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  const b = parse(z.object({ paused: z.boolean(), reason: z.string().trim().max(300).default("") }), ctx.body ?? {});
  const { before, after } = await setPaused(b.paused, b.reason, { id: ctx.actor.id, label: ctx.actor.label });
  if (before.paused !== after.paused) await ctx.audit(after.paused ? "pause" : "resume", "editorial_automation", { reason: after.pauseReason || null });
  revalidatePath("/admin/calendar");
  return json({ paused: after.paused, pausedAt: after.pausedAt, pausedBy: after.pausedBy, reason: after.pauseReason });
});
