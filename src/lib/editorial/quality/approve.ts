import { getDb } from "@/db";
import { isGitItem } from "../git-import";
import { loadCalendar } from "./facts";
import { qualityGate } from "./gate";
import { QualityError, startQualityRun, type ServiceDeps } from "./service";
import { getQualitySettings } from "./settings";
import { recordApproval } from "./store";
import type { QualityRun } from "./types";

/**
 * Human editorial review (D-180). An article that passed every mandatory check waits as "Ready for review"; only a
 * person moves it on. Approving records who approved which check run (so which version of the post), then the item
 * is "Validated" and the publishing policy acts on it as before (D-148). Nothing here publishes.
 *
 * A person can also correct the article (edit the post: the pipeline sees the edit and checks it again) or ask for the
 * checks again without an edit (rerunQuality: after the SEO agent was down, or a media item's alt text was fixed).
 */

/** States a calendar item may be re-checked from (the pipeline then applies the new result). */
const RECHECKABLE = ["images_generated", "ready_for_review", "validation_failed", "content_validated"] as const;

export async function approveQuality(calendarId: string, actor: { id?: string | null; label: string }, opts: { note?: string | null } = {}): Promise<{ runId: string }> {
  const db = await getDb();
  const item = await loadCalendar(db, { calendarId });
  if (!item) throw new QualityError("Calendar item not found.", 404);
  if (item.pipeline_state !== "ready_for_review") throw new QualityError(`Only an item that is ready for review can be approved; this one is "${item.pipeline_state.replace(/_/g, " ")}".`);
  const gate = await qualityGate({ calendarId }, db);
  if (gate.status === "stale") throw new QualityError("The post or its images changed since the checks ran: check it again before approving.", 409);
  if (!gate.passed || !gate.runId) {
    throw new QualityError(
      "Mandatory checks failed or could not be made, so the article cannot be approved.",
      409,
      gate.failures.map((f) => `${f.label}: ${f.explanation}`),
    );
  }
  const note = opts.note?.trim().slice(0, 1000) || null;
  if (!(await recordApproval(db, gate.runId, actor.label, note))) throw new QualityError("This check run was already approved, or is no longer ready for review.", 409);
  const { moveTo } = await import("../pipeline");
  const moved = await moveTo(calendarId, "content_validated", { actor: actor.label, db, from: ["ready_for_review"], note: null, detail: { approvedBy: actor.label, qualityRunId: gate.runId, ...(note ? { note } : {}) } });
  if (!moved) throw new QualityError("The item moved on while it was being approved: reload and try again.", 409);
  const { audit } = await import("../../audit");
  await audit(actor, "seo.calendar.quality_approve", calendarId, { qualityRunId: gate.runId, postId: item.post_id, note });
  return { runId: gate.runId };
}

/**
 * Check an item again (a new check run of the post as it is now). With the quality gate on, the item goes back to
 * "Images ready, checking" so the pipeline applies the new result (ready for review, or validation failed); a person
 * approves again. With the gate off the run is for information only and the item stays where it is.
 */
export async function rerunQuality(calendarId: string, actor: { id?: string | null; label: string }, deps?: ServiceDeps): Promise<QualityRun> {
  const db = await getDb();
  const item = await loadCalendar(db, { calendarId });
  if (!item) throw new QualityError("Calendar item not found.", 404);
  if (!item.post_id) throw new QualityError("This item has no draft post yet.", 409);
  if (item.status === "dropped" || item.status === "published") throw new QualityError(`This item is ${item.status}.`, 409);
  const settings = await getQualitySettings(db);
  const run = await startQualityRun({ postId: item.post_id, calendarId }, { trigger: "rerun", actor, db, deps });
  if ((settings.enabled || isGitItem(item.brief)) && (RECHECKABLE as readonly string[]).includes(item.pipeline_state)) {
    const { moveTo } = await import("../pipeline");
    await moveTo(calendarId, "images_generated", { actor: actor.label, db, from: RECHECKABLE, note: `Checking again (asked by ${actor.label}).`, detail: { qualityRunId: run.id } });
  }
  const { audit } = await import("../../audit");
  await audit(actor, "seo.calendar.quality_rerun", calendarId, { qualityRunId: run.id, postId: item.post_id });
  return run;
}
