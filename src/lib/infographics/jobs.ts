import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { audit } from "../audit";
import { log } from "../log";
import { ACTIVE, dispatch, finish, jobForRun, view, type JobView } from "../media-gen/jobs";
import type { JobRow } from "../media-gen/service";
import type { Actor } from "../posts";
import { PostError } from "../posts";
import { articleText, checkDraft, checkDraftRequest, draftArticle, draftInfographic, INFOGRAPHIC_RULES, type DraftArticle, type DraftDeps, type DraftInput, type DraftResult } from "./draft";
import { LAYOUT_IDS, SHAPE_IDS, THEME_IDS, type Dropped, type InfographicSpec, type LayoutId, type ShapeId, type ThemeId } from "./spec";

/**
 * "Draft from the text" on the Visual crew (D-142). With the SEO agent, a draft is a media generation job of kind
 * `infographic`, run by image_generation_flow (seo-agent/app/flows/media.py) like any generated image: it shows in
 * AI & automation → Runs, uses the crew's model and configuration (Crews → Visual crew → Infographic writing agent), and the
 * dialog follows the job. The crew only drafts words; no image model is called. On completion this app checks every
 * figure against the article (checkDraft) and keeps the draft on the job (`brief`) for the dialog. Without the agent,
 * the web app's own single LiteLLM call drafts it (draft.ts).
 */

/** What a job keeps of the request: the article as the crew reads it, and the dialog's choices. */
type InfographicRequest = { article: DraftArticle; focus: string; layout: LayoutId | null; shape: ShapeId | null; theme: ThemeId | null };

/** The finished draft on the job (`brief`), as the dialog reads it. */
export type InfographicDraftAnswer = { spec: InfographicSpec; dropped: Dropped[]; warnings: string[] };

export type DraftRequestAnswer = { mode: "crew"; job: JobView } | ({ mode: "direct" } & DraftResult);

export type InfographicJobDeps = DraftDeps & { agentReady?: () => Promise<boolean>; dispatch?: (job: JobRow) => Promise<void> };

const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | null => (list.includes(v as T) ? (v as T) : null);

async function agentInstalled(): Promise<boolean> {
  try {
    const [{ seoAgentInstalled }, { agentStatus }] = await Promise.all([import("../modules"), import("../seo-agent/endpoint")]);
    return seoAgentInstalled(await agentStatus());
  } catch {
    return false;
  }
}

/** Whether "Draft from the text" can be offered: the Visual crew (the SEO agent) or the web app's own LiteLLM key. */
export async function infographicDraftAvailable(env: Record<string, string | undefined>): Promise<boolean> {
  const { llmConfig } = await import("../llm/client");
  return Boolean(llmConfig(env)) || (await agentInstalled());
}

/** The editor's "Draft from the text": a crew job when the SEO agent is set up, else the direct call's draft. */
export async function requestInfographicDraft(actor: Actor, input: DraftInput, deps: InfographicJobDeps = {}): Promise<DraftRequestAnswer> {
  if (await (deps.agentReady ?? agentInstalled)()) return { mode: "crew", job: (await createInfographicJob(actor, input, deps)).job };
  return { mode: "direct", ...(await draftInfographic(actor, input, deps)) };
}

/** Record the draft as a job for image_generation_flow and hand it to the agent; the dialog follows the job. */
export async function createInfographicJob(actor: Actor, input: DraftInput, deps: InfographicJobDeps = {}): Promise<{ job: JobView; existing: boolean }> {
  await checkDraftRequest(actor, input, deps.rateLimit);
  const request: InfographicRequest = {
    article: draftArticle(input),
    focus: (input.focus ?? "").trim().slice(0, 600),
    layout: input.layout && input.layout !== "auto" ? oneOf(input.layout, LAYOUT_IDS) : null,
    shape: oneOf(input.shape, SHAPE_IDS),
    theme: oneOf(input.theme, THEME_IDS),
  };
  // A double click (the same person, the same text and choices) gets the draft that is already running.
  const key = createHash("sha256").update(`${actor.id}|infographic|${JSON.stringify(request)}`).digest("hex");
  const db = await getDb();
  const active = async () => (await db.select().from(schema.mediaGenerationJob).where(and(eq(schema.mediaGenerationJob.dedupeKey, key), inArray(schema.mediaGenerationJob.status, [...ACTIVE]))))[0];
  const existing = await active();
  if (existing) return { job: view(existing, []), existing: true };
  let row: JobRow | undefined;
  try {
    [row] = await db
      .insert(schema.mediaGenerationJob)
      .values({
        kind: "infographic",
        userId: actor.id,
        status: "pending",
        purpose: "infographic",
        title: `Infographic: ${request.article.title}`.slice(0, 120),
        prompt: request.focus || request.article.title,
        request: request as unknown as Record<string, unknown>,
        source: "content",
        mode: "crew",
        flow: "image_generation_flow",
        maxAttempts: 1,
        dedupeKey: key,
      })
      .returning();
  } catch (e) {
    const again = await active();
    if (again) return { job: view(again, []), existing: true };
    throw e;
  }
  if (!row) throw new Error("job not recorded");
  await audit(actor, "media.infographic.draft", row.id, { mode: "crew", layout: request.layout, focus: Boolean(request.focus) });
  (await import("../metrics")).recordMediaJobSubmitted("infographic_generation");
  log.info("infographic draft job submitted", { event: "media_job_submitted", jobId: row.id, jobType: "infographic_generation", layout: request.layout, userId: actor.id });
  try {
    await (deps.dispatch ?? dispatch)(row);
  } catch (e) {
    log.warn("dispatching an infographic draft failed; the watchdog retries", { jobId: row.id, err: e });
  }
  const [fresh] = await db.select().from(schema.mediaGenerationJob).where(eq(schema.mediaGenerationJob.id, row.id));
  return { job: view(fresh ?? row, []), existing: false };
}

const requestOf = (j: JobRow) => j.request as unknown as InfographicRequest;

/** What the Visual crew's infographic writer works from (callbacks.ts mediaJobForAgent). */
export function infographicForAgent(j: JobRow) {
  const r = requestOf(j);
  return {
    id: j.id,
    kind: j.kind,
    status: j.status,
    title: j.title,
    purpose: { id: "infographic", label: "Infographic" },
    attempts: j.attempts,
    maxAttempts: j.maxAttempts,
    infographic: { article: r.article, focus: r.focus, layout: r.layout, rules: INFOGRAPHIC_RULES },
  };
}

/** The crew's draft: checked against the article the crew read, kept on the job for the dialog, and the job closed. */
export async function completeInfographicJob(id: string, runId: string | null, raw: unknown): Promise<{ status: string; layout: string; items: number; dropped: number }> {
  const j = await jobForRun(id, runId);
  if (j.kind !== "infographic") throw new PostError("This job is not an infographic draft.", 400);
  const r = requestOf(j);
  const checked = checkDraft(raw, articleText(r.article), { title: r.article.title, layout: r.layout, shape: r.shape ?? undefined, theme: r.theme ?? undefined });
  if (!checked.usable) {
    await finish(id, "failed", { code: "invalid", message: "The Visual crew's draft had no usable words. Try again, or start from a blank infographic.", runId });
    return { status: "failed", layout: checked.spec.layout, items: 0, dropped: 0 };
  }
  const answer: InfographicDraftAnswer = { spec: checked.spec, dropped: checked.dropped, warnings: checked.warnings };
  const db = await getDb();
  await db
    .update(schema.mediaGenerationJob)
    .set({ brief: answer as unknown as Record<string, unknown>, updatedAt: new Date() })
    .where(and(eq(schema.mediaGenerationJob.id, id), inArray(schema.mediaGenerationJob.status, [...ACTIVE])));
  const done = await finish(id, "completed", { runId, message: checked.dropped.length ? `${checked.dropped.length} item(s) left out: their figures are not in the article.` : undefined });
  log.info("infographic drafted by the crew", { operation: "media_infographic", jobId: id, layout: checked.spec.layout, items: checked.spec.items.length, dropped: checked.dropped.length });
  return { status: done?.status ?? j.status, layout: checked.spec.layout, items: checked.spec.items.length, dropped: checked.dropped.length };
}

/** A completion sent again after its answer was lost: the same summary, from the job. */
export function completedInfographic(j: JobRow): { status: string; layout: string; items: number; dropped: number } {
  const a = (j.brief ?? {}) as Partial<InfographicDraftAnswer>;
  return { status: j.status, layout: a.spec?.layout ?? "", items: a.spec?.items.length ?? 0, dropped: a.dropped?.length ?? 0 };
}
