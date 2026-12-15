import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { createJob } from "../media-gen/jobs";
import { AgentError, kickoff, type AgentDeps, type NewsFlowName } from "../seo-agent/client";
import { newsDeskState, newsDeskStateText } from "./schema";
import { getNewsSettings, NewsError } from "./service";

/**
 * Admin actions that start news flows in the seo-agent: discovery (`news_job_flow`, `news_ingest_flow`) and the topic
 * classifier's training (`news_train_flow`, which ingest's classify step serves). Legacy per-story news flows
 * (`news_dispatch_flow`, `news_draft_flow`, `news_image_flow`, `news_style_review_flow`, `news_playground_flow`) were
 * removed in favour of the unified Editorial Calendar pipeline (research, then `draft_topic_flow` and `add_images_to_draft_flow`).
 */
async function start(flow: NewsFlowName, inputs: Record<string, unknown>, actor: string, deps?: AgentDeps) {
  const state = newsDeskState(await getNewsSettings().catch(() => null), deps?.env);
  if (!state.on) throw new NewsError(newsDeskStateText(state), 409);
  try {
    return await kickoff(flow, inputs, { actor }, deps);
  } catch (e) {
    if (e instanceof AgentError) throw new NewsError(`The agent refused: ${e.message}`, e.status >= 500 ? 503 : e.status);
    throw e;
  }
}

export const runJob = (jobId: string, actor: string, opts: { dryRun?: boolean; llm?: boolean } = {}, deps?: AgentDeps) =>
  start("news_job_flow", { job_id: jobId, dry_run: Boolean(opts.dryRun), llm: opts.llm ?? true, trigger: opts.dryRun ? "dry_run" : "manual", actor }, actor, deps);
export const retryRun = (jobId: string, runId: string, actor: string, deps?: AgentDeps) => start("news_job_flow", { job_id: jobId, retry_of: runId, trigger: "retry", actor }, actor, deps);
export const testSources = (sourceIds: string[], actor: string, deps?: AgentDeps) => start("news_ingest_flow", { source_ids: sourceIds, force: true, actor }, actor, deps);
/** Editorial → Editorial Settings → Content Types → Topic categories → Retrain now / Bootstrap labels with Claude: retrains the topic classifier (bootstrap labels first). */
export const train = (bootstrap: boolean, actor: string, deps?: AgentDeps) => start("news_train_flow", { bootstrap, actor }, actor, deps);

/** Featured image regeneration now uses the unified `image_generation_flow`. */
export async function regenerateImage(articleId: string, actor: string, opts: { prompt?: string; provider?: "template" | "litellm" | null } = {}) {
  const db = await getDb();
  const [a] = rowsOf<{ post_id: string | null }>(await db.execute(sql`select post_id from news_articles where id = ${articleId} limit 1`));
  const postId = a?.post_id;
  if (!postId) throw new NewsError("No linked post found for this article.", 404);
  const [u] = rowsOf<{ id: string }>(await db.execute(sql`select id from "user" where role = 'admin' order by created_at limit 1`));
  if (!u) throw new NewsError("No admin user exists to start image generation.", 409);
  const { job } = await createJob(
    { kind: "person", actor: { id: u.id, role: "admin", label: actor } },
    {
      kind: "image",
      purpose: "featured",
      source: opts.prompt?.trim() ? "prompt" : "summary",
      prompt: opts.prompt?.trim() ?? "",
      postId,
      count: 1,
      mode: "crew",
      review: true,
      enhance: true,
    },
  );
  return { run_id: job.runId ?? job.id, job_id: job.id, status: job.status };
}

const REMOVED_MSG = "This legacy news flow was removed. News topics now run through the Editorial Calendar, where they are researched and written.";

export const styleReview = async (...args: [string | null, string, AgentDeps?]) => {
  void args;
  throw new NewsError(REMOVED_MSG, 410);
};
export const playground = async (...args: [{ jobId: string; clusterId: string; profileKey: string; versionA: number; versionB?: number | null }, string, AgentDeps?]) => {
  void args;
  throw new NewsError(REMOVED_MSG, 410);
};
export const saveAsDraft = async (...args: [{ jobId: string; clusterId: string; version: number }, string, AgentDeps?]) => {
  void args;
  throw new NewsError(REMOVED_MSG, 410);
};
