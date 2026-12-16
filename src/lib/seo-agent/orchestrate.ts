import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import type { Actor } from "../posts";
import { CalendarError, createDraftFromItem, getItem, isOutline } from "../seo-intel/calendar";
import { holdScheduledPost } from "../seo-intel/calendar-schedule";
import { DraftError, getDraft, loadBase, openDraft, queueDraft, rejectDraft, reserveDraft, type ExtraTask } from "../seo-intel/drafts";
import { recordApproval } from "../seo-intel/publish";
import { failDraftsWithoutRun } from "../seo-intel/stuck-drafts";
import { AgentError, decide, kickoff, type AgentDeps, type Decision } from "./client";
import { orchestrator } from "./endpoint";

/**
 * The switch between v2 and v4 for every human/scheduled action (endpoint.ts orchestrator(): crewai when the seo-agent
 * is found, legacy when it is disabled). Routes call these; in legacy mode
 * they do exactly what v2 did. In crewai mode a draft owned by the agent (thread_id = draft id) is driven through the
 * seo-agent's CrewAI flows with the split-flow approval pattern (D-56): drafting flows end at ready_for_review; the
 * admin's approval (recorded here, in the authenticated review UI) starts publish_flow. Drafts created by the legacy
 * path keep their legacy behaviour, so switching modes never strands one.
 */

/** "Draft with Claude" / "Fix with Claude" / regenerate from the article panel. */
export async function requestDraft(articleId: string, opts: { mode?: "auto" | "regenerate"; recommendationIds?: string[]; extra?: ExtraTask[]; trigger?: "manual" | "fix"; actor?: string }, deps: AgentDeps = {}) {
  if ((await orchestrator(deps)) === "legacy") return { queued: await queueDraft(articleId, opts), orchestrator: "legacy" as const };
  const db = await getDb();
  const base = await loadBase(db, articleId);
  if (base.status !== "published") return { queued: false, orchestrator: "crewai" as const, reason: "Only published articles get optimisation drafts." };
  const d = await reserveDraft(db, articleId, base, opts.trigger ?? "manual", { threadManaged: true });
  if (d.thread_id !== d.id) return { queued: await queueDraft(articleId, opts), orchestrator: "legacy" as const, reason: "An open legacy draft exists for this article." };
  let r: Awaited<ReturnType<typeof kickoff>>;
  try {
    r = await kickoff("optimize_article_flow", { article_id: articleId, draft_id: d.id, recommendation_ids: opts.recommendationIds ?? [], extra: opts.extra ?? [], trigger: opts.trigger ?? "manual" }, { actor: opts.actor }, deps);
  } catch (e) {
    // The draft was reserved "generating" and no run will write it: show it failed (Regenerate) instead of "being
    // written" for ever. Not when a run for it is queued or running (one already was, or the agent recorded this
    // kickoff and only its answer was lost). If this fails too, the agent's sweep releases the draft later.
    await failDraftsWithoutRun(db, { draftId: d.id, olderThanSeconds: 0, reason: `The SEO agent did not start drafting: ${e instanceof Error ? e.message : String(e)}`, actor: opts.actor }).catch(() => []);
    throw e;
  }
  return { queued: !r.existing, orchestrator: "crewai" as const, draftId: d.id, runId: r.run_id };
}

/** Approve: record the approval (same preflight as v2), then the decision starts publish_flow with its id. */
export async function approve(draftId: string, actor: Actor, publishAt: string | null, deps: AgentDeps = {}) {
  const d = await getDraft(draftId);
  if (!d) throw new DraftError("Draft not found.", 404);
  if (!d.thread_id) return null; // legacy draft: the caller uses v2's approveDraft
  const a = await recordApproval(draftId, actor, { publishAt });
  if (a.publishAt) return { status: "scheduled" as const, publishAt: a.publishAt, approvalId: a.approvalId };
  const r = await send(draftId, { decision: "approve", approval_id: a.approvalId, accepted_change_ids: a.acceptedChangeIds, actor: actor.label }, deps);
  return { status: "publishing" as const, approvalId: a.approvalId, runId: r.run_id };
}

/** Reject: v2's reject (status + reason + audit by the route), then the agent cancels any drafting run for it. */
export async function reject(draftId: string, actor: Actor, reason: string | null, deps: AgentDeps = {}) {
  const r = await rejectDraft(draftId, actor, reason);
  const d = await getDraft(draftId);
  // The agent's reject also calls back /drafts/{id}/reject, which is a no-op for an already rejected draft.
  if (d?.thread_id) await send(draftId, { decision: "reject", feedback: reason, actor: actor.label }, deps).catch((e) => (e instanceof DraftError && e.status === 503 ? null : Promise.reject(e)));
  return r;
}

/** Regenerate: legacy → v2 job; crewai → a new drafting flow run with the reviewer's feedback. */
export async function regenerate(draftId: string, actor: Actor, feedback: string | null, deps: AgentDeps = {}) {
  const d = await getDraft(draftId);
  if (!d) throw new DraftError("Draft not found.", 404);
  if (!d.thread_id) return { queued: await queueDraft(d.article_id, { mode: "regenerate", trigger: "manual", actor: actor.label }), orchestrator: "legacy" as const };
  const r = await send(draftId, { decision: "regenerate", feedback, actor: actor.label }, deps);
  return { queued: true, orchestrator: "crewai" as const, runId: r.run_id };
}

async function send(draftId: string, decision: Decision, deps: AgentDeps) {
  try {
    return await decide(draftId, decision, deps);
  } catch (e) {
    if (e instanceof AgentError) throw new DraftError(`The SEO agent could not take the decision: ${e.message}`, e.status >= 500 ? 503 : e.status);
    throw e;
  }
}

/** Scheduler tick (publishDueDrafts): a scheduled, agent-owned draft's time has come → publish_flow with its approval. */
export async function resumeScheduled(draftId: string, now = new Date(), deps: AgentDeps = {}) {
  const db = await getDb();
  const [a] = rowsOf<{ id: string; accepted_change_ids: unknown; approved_by: string }>(
    await db.execute(sql`select id, accepted_change_ids, approved_by from seo_draft_approvals where draft_id = ${draftId} and used_at is null and expires_at > ${now.toISOString()} order by created_at desc limit 1`),
  );
  if (!a) throw new DraftError("No pending approval for this scheduled draft.", 409);
  const ids = Array.isArray(a.accepted_change_ids) ? a.accepted_change_ids.map(String) : String(a.accepted_change_ids ?? "").replace(/^\{|\}$/g, "").split(",").filter(Boolean);
  await send(draftId, { decision: "approve", approval_id: a.id, accepted_change_ids: ids, actor: a.approved_by }, deps);
}

/**
 * Editorial calendar, "Generate draft": the item's CMS draft post (an outline from the brief, or the outline post it
 * already has) → content_research_agent_flow, which stores a research brief and starts draft_topic_flow, which writes
 * the article into that post (handoff.ts) and starts add_images_to_draft_flow (seo-agent workflow triggers). Research
 * first is the only path (D-197). Legacy mode (no SEO agent) stops at the outline post.
 */
/**
 * D-223: the SEO agent never writes or rewrites an article pushed from Git: its text is the author's, and a change is
 * made in the repository and pushed again. Every drafting entry point calls this first.
 */
export const GIT_NO_DRAFT = "This article was pushed from Git: the crew never writes or rewrites it. Change the file in the repository and push it again.";
async function refuseGitItem(calendarId: string) {
  const [r] = rowsOf<{ source: string | null }>(await (await getDb()).execute(sql`select brief ->> 'source' as source from seo_editorial_calendar where id = ${calendarId}`));
  if (r?.source === "git") throw new CalendarError(GIT_NO_DRAFT, 409);
}

export async function draftNewArticle(calendarId: string, actor: Actor, deps: AgentDeps = {}) {
  await refuseGitItem(calendarId);
  const created = await createDraftFromItem(calendarId, actor);
  if ((await orchestrator(deps)) === "legacy") return { ...created, orchestrator: "legacy" as const };
  return { ...created, ...(await startDrafting(calendarId, created.postId, actor, { trigger: "calendar" }, deps)) };
}

/** content_research_agent_flow's `feedback` input takes at most this many characters (seo-agent/app/state.py ResearchDraftInput). */
export const FEEDBACK_MAX = 2000;

/**
 * The feedback for an Improve run, within FEEDBACK_MAX: the standing instruction, the editor's new request (cut only if
 * it alone would not fit) and as many earlier comments as fit, newest first. Earlier comments longer than the room left
 * are dropped whole rather than cut mid-sentence.
 */
export function improveFeedback(asked: string | null, earlier: string[], max = FEEDBACK_MAX, head: string = IMPROVE_FEEDBACK): string {
  const askLine = asked ? `The editor also asks: ${asked}` : "";
  const fixed = [head, askLine].filter(Boolean).join("\n");
  if (fixed.length > max) return fixed.slice(0, max);
  const label = "Previous editor comments to keep satisfied:";
  let room = max - fixed.length - 1 - label.length - 1;
  const kept: string[] = [];
  for (const c of [...earlier].reverse()) {
    const line = `- ${c}`;
    if (line.length + 1 > room) continue;
    kept.unshift(line);
    room -= line.length + 1;
  }
  return kept.length ? [head, `${label}\n${kept.join("\n")}`, askLine].filter(Boolean).join("\n") : fixed;
}

/**
 * KAN-141: Improve on an item with no written draft (research or drafting failed, or none was written) is a fresh run,
 * not a revision: the request and earlier comments go to the researcher as `notes` (improveFeedback's layout under this
 * head), and the writer writes a new article.
 */
export const NO_DRAFT_NOTES =
  "There is no draft yet (an earlier attempt failed or none was written): research the topic from the brief and write a new article, taking the editor's comments below into account.";

/** The editor's request to Improve, sent as feedback; the Content Writer gets the current draft next to it (`current_draft`). */
export const IMPROVE_FEEDBACK =
  "Improve the current draft (current_draft) instead of starting over: keep its structure, the author's voice and everything that is correct; fix factual and technical errors against the research; complete every outline section it is missing or treats thinly; make code examples minimal, runnable and consistent; cut padding and repetition; keep its first-hand material. Return the complete revised article.";

/**
 * Editorial calendar, "Improve": the item is researched again with the editor's request (content_research_agent_flow),
 * then draft_topic_flow revises the item's current draft (its CMS post, as the editor left it) from that research and
 * returns a revised version, which replaces the post body only if nobody edits the post meanwhile (handoff.ts). A
 * scheduled post goes back to draft first: the person reviews the improved text and schedules it again. An item with no
 * written draft (KAN-141) gets a fresh research run instead, its comments as the researcher's notes.
 */
export async function improveCalendarDraft(calendarId: string, actor: Actor, instructions: string | null, deps: AgentDeps = {}) {
  await refuseGitItem(calendarId);
  if ((await orchestrator(deps)) === "legacy") throw new CalendarError("Regenerate needs the SEO agent, and it is disabled (Settings → Integrations → SEO agent).", 409);
  const item = await getItem(calendarId);
  if (!item) throw new CalendarError("Calendar item not found.", 404);
  if (item.draft === "published") throw new CalendarError("This item is already published. Improve published articles from the review queue.", 409);
  if (item.draft === "writing") throw new CalendarError("The SEO agent is already writing this draft.", 409);
  const db = await getDb();
  const [current] = item.postId ? rowsOf<{ body: string | null }>(await db.execute(sql`select body from post where id = ${item.postId} and deleted_at is null`)) : [];
  const body = String(current?.body ?? "");
  const asked = instructions?.trim().slice(0, 1500) || null;
  const existingComments = Array.isArray((item.brief as { reviewComments?: unknown[] }).reviewComments)
    ? ((item.brief as { reviewComments: { text?: string; at?: string; by?: string }[] }).reviewComments).filter((c) => c && typeof c.text === "string" && c.text.trim())
    : [];
  const saveComment = async () => {
    if (!asked) return;
    const updatedComments = [...existingComments, { text: asked, at: new Date().toISOString(), by: actor.label }].slice(-20);
    await db.execute(sql`update seo_editorial_calendar set brief = brief || ${JSON.stringify({ reviewComments: updatedComments })}::jsonb, updated_at = now() where id = ${calendarId}`);
  };
  // KAN-141: no written draft (the same rule as calendarBrief's currentDraft): a fresh research run, with the comments
  // as the researcher's notes. As a revision the researcher had nothing to revise and gave up (KWOK, 2026-12-14).
  if (!current || body.trim() === "" || isOutline(body)) {
    await saveComment();
    const notes = improveFeedback(asked, existingComments.slice(-5).map((c) => String(c.text)), FEEDBACK_MAX, NO_DRAFT_NOTES);
    const postId = current ? item.postId! : (await createDraftFromItem(calendarId, actor)).postId;
    return { ...(await startDrafting(calendarId, postId, actor, { trigger: "improve", notes, fresh: true }, deps)), unscheduled: false };
  }
  if (!["ready", "scheduled", "failed"].includes(item.draft)) throw new CalendarError("Generate the draft first: there is nothing to regenerate yet.", 409);
  // The writer reads the first CURRENT_DRAFT_CHARS only and its revision replaces the whole body (handoff.ts): the rest
  // of a longer draft would be lost. Checked before the post is unscheduled.
  const { CURRENT_DRAFT_CHARS } = await import("./callbacks");
  if (body.length > CURRENT_DRAFT_CHARS)
    throw new CalendarError(`This draft is longer than the ${CURRENT_DRAFT_CHARS.toLocaleString("en-US")} characters the writer can read, so Improve would drop the rest. Edit it by hand.`, 409);
  const unscheduled = await holdScheduledPost(
    calendarId,
    actor,
    item.scheduleOrigin === "person" ? "Unscheduled while the draft is improved. Review it and press Schedule again." : "Unscheduled while the draft is improved. Once it passes its checks again, the publishing policy decides what happens next.",
  );
  await saveComment();
  const feedback = improveFeedback(asked, existingComments.slice(-5).map((c) => String(c.text)));
  return { ...(await startDrafting(calendarId, item.postId!, actor, { trigger: "improve", feedback, fresh: true }, deps)), unscheduled };
}

/**
 * Start drafting an item's post: content_research_agent_flow, then draft_topic_flow and add_images_to_draft_flow (D-179;
 * the only path since D-197). `feedback` (Improve) goes to the researcher and the writer, and the writer revises the
 * current draft. `fresh`: an open draft row from an earlier run is closed first, so the new one snapshots the post as it
 * is now (the handoff only writes over exactly that text).
 */
async function startDrafting(
  calendarId: string,
  postId: string,
  actor: Actor,
  opts: { trigger: string; feedback?: string; notes?: string; fresh?: boolean; resumeDraftId?: string },
  deps: AgentDeps,
) {
  await refuseGitItem(calendarId);
  const db = await getDb();
  let d: { id: string };
  if (opts.resumeDraftId) {
    // D-391: the caller already claimed the failed draft (generation_failed → generating), so it is the one run.
    d = { id: opts.resumeDraftId };
  } else {
    const open = await openDraft(db, postId);
    if (open?.status === "generating") throw new CalendarError("The SEO agent is already writing this draft.", 409);
    if (open && ["scheduled", "publishing"].includes(open.status)) throw new CalendarError("This draft is approved and waiting to publish.", 409);
    if (open && opts.fresh) await db.execute(sql`update seo_drafts set status = 'superseded', failure_reason = 'Replaced by a new run (Improve).', updated_at = now() where id = ${open.id}`);
    const base = await loadBase(db, postId);
    d = await reserveDraft(db, postId, base, opts.trigger, { kind: "new_article", threadManaged: true, calendarId });
    // A draft reused after a failed attempt shows as being written again, not failed, while the new run works.
    await db.execute(sql`update seo_drafts set status = 'generating', failure_reason = null, calendar_id = ${calendarId}, updated_at = now() where id = ${d.id} and status = 'generation_failed'`);
  }
  await db.execute(sql`update seo_editorial_calendar set status = 'drafting', updated_at = now() where id = ${calendarId} and status not in ('published', 'dropped')`);
  const inputs: Record<string, unknown> = { calendar_id: calendarId, draft_id: d.id, article_id: postId };
  if (opts.feedback) inputs.feedback = opts.feedback.slice(0, FEEDBACK_MAX);
  else if (opts.notes) inputs.notes = opts.notes.slice(0, FEEDBACK_MAX); // KAN-141: a fresh run's comments (no draft to revise)
  if (opts.resumeDraftId) inputs.resume = true;
  const flow = DRAFTING_FLOW;
  const { moveTo } = await import("../editorial/pipeline");
  await moveTo(calendarId, "article_research", { actor: actor.label, db, note: null, detail: { trigger: opts.trigger, draftId: d.id, flow } });
  let r: Awaited<ReturnType<typeof kickoff>>;
  try {
    r = await kickoff(flow, inputs, { actor: actor.label }, deps);
  } catch (e) {
    // Nothing will write this draft: say so instead of showing "writing" for ever.
    const why = `The SEO agent did not start writing: ${e instanceof Error ? e.message : String(e)}`.slice(0, 1000);
    await db.execute(sql`update seo_drafts set status = 'generation_failed', failure_reason = ${why}, updated_at = now() where id = ${d.id} and status = 'generating'`);
    await moveTo(calendarId, "generation_failed", { actor: actor.label, db, note: why });
    throw e;
  }
  return { orchestrator: "crewai" as const, draftId: d.id, runId: r.run_id, flow };
}

/**
 * D-391 (KAN-177), Calendar "Resume from failed stage": a drafting chain that failed after its research finished starts
 * again from the stage that failed. The research flow runs with resume: true and the same feedback or notes as the
 * failed run; when the hash of what it would research from matches the stored checkpoint (editorial/checkpoints.ts),
 * it reuses that brief with no research model calls and hands it straight to draft_topic_flow. If the brief, notes,
 * feedback or Lab setting changed since, the hash differs and the research runs again. Offered only for a failed draft
 * with a research checkpoint; one resume at a time (the failed draft row is claimed with a compare-and-set).
 */
export async function resumeCalendarDraft(calendarId: string, actor: Actor, deps: AgentDeps = {}) {
  await refuseGitItem(calendarId);
  if ((await orchestrator(deps)) === "legacy") throw new CalendarError("Resume needs the SEO agent, and it is disabled (Settings → Integrations → SEO agent).", 409);
  const item = await getItem(calendarId);
  if (!item) throw new CalendarError("Calendar item not found.", 404);
  if (item.draft === "writing") throw new CalendarError("The SEO agent is already writing this draft.", 409);
  if (item.draft !== "failed" || !item.postId) throw new CalendarError("Only a failed draft can be resumed. Use Generate draft or Improve.", 409);
  const db = await getDb();
  const { hasResearchCheckpoint } = await import("../editorial/checkpoints");
  if (!(await hasResearchCheckpoint(db, calendarId)))
    throw new CalendarError("Nothing to resume: no stage of this item's drafting finished, so it would start from the beginning. Use Improve or Generate draft.", 409);
  const open = await openDraft(db, item.postId);
  if (open?.status !== "generation_failed") throw new CalendarError("Only a failed draft can be resumed. Use Generate draft or Improve.", 409);
  // The same request as the failed run, so the research inputs (and their hash) are the same.
  const [last] = rowsOf<{ inputs: unknown }>(
    await db.execute(sql`select inputs from seo_flow_runs where flow_name = ${DRAFTING_FLOW} and inputs ->> 'calendar_id' = ${calendarId} order by started_at desc limit 1`),
  );
  const prev = (typeof last?.inputs === "string" ? JSON.parse(last.inputs) : (last?.inputs ?? {})) as { feedback?: unknown; notes?: unknown };
  const feedback = typeof prev.feedback === "string" && prev.feedback ? prev.feedback : undefined;
  const notes = !feedback && typeof prev.notes === "string" && prev.notes ? prev.notes : undefined;
  // Two presses (or two admins) at once: only the one that flips the failed row starts a run.
  const claimed = rowsOf(
    await db.execute(sql`update seo_drafts set status = 'generating', failure_reason = null, calendar_id = ${calendarId}, updated_at = now() where id = ${open.id} and status = 'generation_failed' returning id`),
  );
  if (!claimed.length) throw new CalendarError("This draft is already being resumed.", 409);
  return { ...(await startDrafting(calendarId, item.postId, actor, { trigger: "resume", feedback, notes, resumeDraftId: open.id }, deps)), resumed: true as const };
}

/**
 * D-346, Calendar "Rewrite sections": draft_topic_flow rewrites only the picked H2 sections of the item's written draft,
 * from the item's latest research brief, and the web app splices each one into the post as it is when the run saves
 * (editorial/sections.ts), so the person's edits elsewhere stay. A section edited while the crew writes is not replaced.
 * The post must be a draft or in review: a scheduled post is unscheduled by the person first, as the rewrite is new
 * text to review.
 */
export async function startSectionRewrite(calendarId: string, headings: string[], actor: Actor, instructions: string | null, deps: AgentDeps = {}) {
  await refuseGitItem(calendarId);
  if ((await orchestrator(deps)) === "legacy") throw new CalendarError("Rewriting sections needs the SEO agent, and it is disabled (Settings → Integrations → SEO agent).", 409);
  const { SECTIONS_MAX, findSection, sectionHash, splitSections } = await import("../editorial/sections");
  const picked = [...new Map(headings.map((h) => [h.trim().toLowerCase(), h.trim()])).values()].filter(Boolean);
  if (!picked.length || picked.length > SECTIONS_MAX) throw new CalendarError(`Pick 1 to ${SECTIONS_MAX} sections to rewrite.`, 400);
  const item = await getItem(calendarId);
  if (!item) throw new CalendarError("Calendar item not found.", 404);
  if (item.draft === "writing") throw new CalendarError("The SEO agent is already writing this draft.", 409);
  if (item.draft === "scheduled") throw new CalendarError("This post is scheduled. Unschedule it before rewriting sections, then review the new text and schedule it again.", 409);
  if (item.draft !== "ready" || !item.postId) throw new CalendarError("Only a written draft has sections to rewrite. Generate the draft first.", 409);
  const db = await getDb();
  const [post] = rowsOf<{ body: string | null; status: string }>(await db.execute(sql`select body, status from post where id = ${item.postId} and deleted_at is null`));
  if (!post || !["draft", "review"].includes(post.status)) throw new CalendarError("Only a draft or in-review post can have sections rewritten.", 409);
  const { CURRENT_DRAFT_CHARS } = await import("./callbacks");
  const body = String(post.body ?? "");
  // The writer reads the current draft for context; past what it can read it would write sections blind.
  if (body.length > CURRENT_DRAFT_CHARS) throw new CalendarError(`This draft is longer than the ${CURRENT_DRAFT_CHARS.toLocaleString("en-US")} characters the writer can read. Edit it by hand.`, 409);
  const sections = splitSections(body);
  const targets = picked.map((h) => {
    const s = findSection(sections, h);
    if (!s) throw new CalendarError(`The draft has no single section headed “${h.slice(0, 120)}”.`, 409);
    return { heading: s.heading, base_hash: sectionHash(s.text) };
  });
  const open = await openDraft(db, item.postId);
  if (open?.status === "generating") throw new CalendarError("The SEO agent is already writing this draft.", 409);
  if (open && ["scheduled", "publishing"].includes(open.status)) throw new CalendarError("This draft is approved and waiting to publish.", 409);
  if (open) await db.execute(sql`update seo_drafts set status = 'superseded', failure_reason = 'Replaced by a new run (Rewrite sections).', updated_at = now() where id = ${open.id}`);
  const base = await loadBase(db, item.postId);
  const d = await reserveDraft(db, item.postId, base, "sections", { kind: "new_article", threadManaged: true, calendarId });
  // The item's notes stay as they were while the sections are written, and if the rewrite fails (handoff.ts
  // crewNotesForPost and the Calendar read the newest draft row); the save then keeps those still about the post.
  await db.execute(sql`
    update seo_drafts d set flags = prev.flags, document = prev.document
    from (select flags, document from seo_drafts where calendar_id = ${calendarId} and kind = 'new_article' and id <> ${d.id} order by created_at desc limit 1) prev
    where d.id = ${d.id}`);
  const inputs: Record<string, unknown> = { calendar_id: calendarId, draft_id: d.id, article_id: item.postId, sections: targets };
  const asked = instructions?.trim().slice(0, 1500);
  if (asked) inputs.feedback = `Rewrite only the sections listed in sections_to_rewrite. The editor asks: ${asked}`.slice(0, FEEDBACK_MAX);
  let r: Awaited<ReturnType<typeof kickoff>>;
  try {
    r = await kickoff(SECTIONS_FLOW, inputs, { actor: actor.label }, deps);
  } catch (e) {
    const why = `The SEO agent did not start rewriting: ${e instanceof Error ? e.message : String(e)}`.slice(0, 1000);
    await db.execute(sql`update seo_drafts set status = 'generation_failed', failure_reason = ${why}, updated_at = now() where id = ${d.id} and status = 'generating'`);
    throw e;
  }
  return { orchestrator: "crewai" as const, draftId: d.id, runId: r.run_id, flow: SECTIONS_FLOW, sections: targets.map((t) => t.heading) };
}

/** The flow a section rewrite runs (D-346): the writer only, from the item's latest research brief. */
export const SECTIONS_FLOW = "draft_topic_flow" as const;

/** The flow every calendar draft and Improve starts with (D-197: research first is the only path). */
export const DRAFTING_FLOW = "content_research_agent_flow" as const;

/**
 * Owner decision 2026-11-10: picking a date for an item that has no draft yet starts "Generate draft" by itself. Same
 * path as the button: a CMS DRAFT post (never published) and, in crewai mode, the research and drafting flows write it. The post is
 * scheduled only once the person has seen the draft and presses Schedule (calendar-schedule.ts). Returns null when the
 * item has a draft already.
 */
export async function draftIfScheduled(calendarId: string, actor: Actor, deps: AgentDeps = {}) {
  const item = await getItem(calendarId);
  if (!item || !item.targetDate || !["none", "outline"].includes(item.draft)) return null;
  if (item.draft === "outline" && (await orchestrator(deps)) === "legacy") return null;
  // With a preparation lead (Editorial → Settings), writing starts that many hours before publication: the
  // editorial tick starts it then (lib/editorial/pipeline.ts).
  const [{ getEditorialSettings }, { shouldDraftNow }] = await Promise.all([import("../editorial/settings"), import("../editorial/pipeline")]);
  const settings = await getEditorialSettings();
  if (!shouldDraftNow(item, settings)) return null;
  if ((await import("../editorial/policy")).workHalted(settings)) {
    await deferWriting(calendarId);
    return null;
  }
  return draftNewArticle(calendarId, actor, deps);
}

/**
 * D-184: an automatic draft (a news topic, a content idea): written now, or, while the editorial calendar is paused with
 * "also stop writing and images", held back until Resume (the editorial tick writes it then). "Generate draft" and the
 * other buttons a person presses call draftNewArticle directly and are never held back.
 */
export async function draftOrDefer(calendarId: string, actor: Actor, deps: AgentDeps = {}) {
  const [{ getEditorialSettings }, { workHalted }] = await Promise.all([import("../editorial/settings"), import("../editorial/policy")]);
  if (workHalted(await getEditorialSettings())) {
    await deferWriting(calendarId);
    return { deferred: true as const, postId: null };
  }
  return draftNewArticle(calendarId, actor, deps);
}

/** Marks an item's writing as held back: the calendar says why, and the editorial tick writes it after Resume. */
async function deferWriting(calendarId: string): Promise<void> {
  const { WRITING_DEFERRED_NOTE } = await import("../editorial/policy");
  const db = await getDb();
  await db.execute(sql`
    update seo_editorial_calendar set brief = coalesce(brief, '{}'::jsonb) || '{"writingDeferred": true}'::jsonb, pipeline_note = ${WRITING_DEFERRED_NOTE}
    where id = ${calendarId}`);
}

/** "Run now" for the weekly drafts (crewai mode; the CronJob runs it on schedule). legacy → null (v2 batch). */
export async function weekly(actor?: string, deps: AgentDeps = {}) {
  if ((await orchestrator(deps)) === "legacy") return null;
  return kickoff("weekly_recommendations_flow", {}, { actor }, deps);
}

export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const w = Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / 86_400_000 + 1) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}
