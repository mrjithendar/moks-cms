import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";

/**
 * Drafts the SEO agent owns (thread_id = draft id) that stay "generating" with no flow run left to finish them. Found on
 * production on 2026-12-05: 21 optimisation drafts reserved between 2026-11-21 and 2026-11-30, 13 whose run had failed
 * (before 2026-11-29 a run that raised, timed out or was cancelled did not touch its draft) and 8 the weekly run reserved
 * and then failed before it started their runs. Nothing would ever move them: the review page showed "being written"
 * with no Regenerate, and the one-open-draft-per-article rule kept their articles out of every new draft.
 *
 * `failDraftsWithoutRun` marks such drafts generation_failed (the review page then offers Regenerate). The check that no
 * queued or running run names the draft and the update are one statement, so a run recorded meanwhile is either seen
 * or still delivers: a run's writes (save, status) accept a failed draft, and its save puts it back in review. A draft
 * touched within `olderThanSeconds` is left alone: it may have been reserved for a run that is about to be created. The
 * SEO agent's sweep (seo-agent app/runs.py FlowRunner.reconcile_drafts) passes its flow wall-clock limit plus the
 * orphan margin, the longest a reserved draft can wait for its run (the weekly run reserves its drafts first and starts
 * their runs a few at a time, within its own time limit). Drafts without an owning run (thread_id null, the legacy job
 * queue) are never touched here.
 */
export const NO_RUN_REASON = "No drafting run is working on this draft any more (it failed, was stopped, or never started). Regenerate to try again.";

export type ReleasedDraft = { id: string; kind: string; calendarId: string | null };

export async function failDraftsWithoutRun(db: Db, opts: { olderThanSeconds: number; draftId?: string; reason?: string; actor?: string }): Promise<ReleasedDraft[]> {
  const reason = (opts.reason ?? NO_RUN_REASON).slice(0, 1000);
  const rows = rowsOf<{ id: string; kind: string | null; calendar_id: string | null }>(
    await db.execute(sql`
      update seo_drafts d set status = 'generation_failed', failure_reason = ${reason}, updated_at = now()
      where d.status = 'generating' and d.thread_id = d.id::text
        ${opts.draftId ? sql`and d.id = ${opts.draftId}` : sql``}
        ${opts.olderThanSeconds > 0 ? sql`and d.updated_at < now() - make_interval(secs => ${opts.olderThanSeconds})` : sql``}
        and not exists (
          select 1 from seo_flow_runs r
          where r.status in ('queued', 'running', 'retrying') and (r.draft_id = d.id or r.inputs ->> 'draft_id' = d.id::text))
      returning d.id, d.kind, d.calendar_id`),
  );
  const released = rows.map((r) => ({ id: String(r.id), kind: String(r.kind ?? "optimize"), calendarId: r.calendar_id ? String(r.calendar_id) : null }));
  // A calendar item follows its draft, as with the agent's own generation_failed (callbacks.ts setDraftStatus): only an
  // item still shown as being written moves.
  const calendar = released.filter((d) => d.calendarId);
  if (calendar.length) {
    const { moveTo } = await import("../editorial/pipeline");
    for (const d of calendar) {
      await moveTo(d.calendarId!, "generation_failed", { actor: opts.actor ?? "seo-agent", db, note: reason, from: ["article_research"], detail: { draftId: d.id, reconciled: true } }).catch((err) =>
        log.warn("calendar item not moved after its draft failed", { err, operation: "seo_stuck_drafts" }),
      );
    }
  }
  if (released.length) log.warn("drafts left generating without a run marked failed", { operation: "seo_stuck_drafts", outcome: "released", count: released.length });
  return released;
}

/**
 * POST /drafts/reconcile — the SEO agent's sweep (at start-up and every minute, seo-agent app/runs.py): drafts it owns
 * that are "generating", untouched for `olderThanSeconds`, with no queued or running run, become generation_failed.
 */
export async function reconcileDraftsCallback(body: unknown) {
  const r = z.object({ olderThanSeconds: z.number().int().positive() }).safeParse(body ?? {});
  if (!r.success) {
    const { CallbackError } = await import("../seo-agent/callbacks");
    throw new CallbackError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  }
  const released = await failDraftsWithoutRun(await getDb(), { olderThanSeconds: r.data.olderThanSeconds });
  return { released: released.length, draftIds: released.map((d) => d.id) };
}
