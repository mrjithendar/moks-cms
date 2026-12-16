import { getDb, type Db } from "@/db";
import { log } from "@/lib/log";
import { auditRow, claimsOf, missingAsUnverified, ruleChecks, visualChecks } from "./checks";
import { contentHash, contentHashes, gatherFacts, loadImages, loadPost } from "./facts";
import { getQualitySettings } from "./settings";
import { getRun, insertRun, runningRuns, setAgentRun, settleSource, writeAudits, writeChecks, writeClaims } from "./store";
import type { AgentSource, QualityRun } from "./types";

/**
 * Article quality validation (D-180): one check run of a post.
 *
 * 1. The web app's rules run at once, on the facts as they are now (facts.ts, checks.ts).
 * 2. The two agent sources start as flow runs in the SEO agent: visual_auditor_flow (the Visual Auditor on cms-vision,
 *    with the image-seo and technical-diagram-review skills) and editorial_quality_flow (the Editorial Quality
 *    Reviewer). Each reads what it needs through the callback API and reports its results (callbacks.ts).
 * 3. A source that cannot start, or whose run ends without reporting, gets every one of its checks as unverified,
 *    never as passed (pollRunning, called by the worker tick). With nothing pending, the run completes with its
 *    readiness: ready_for_review when every mandatory check passed, else blocked.
 *
 * Nothing here changes the post, its images or the calendar item; the pipeline (pipeline.ts) moves the item on.
 */

export const AGENT_FLOWS: Record<AgentSource, "visual_auditor_flow" | "editorial_quality_flow"> = { visual: "visual_auditor_flow", editorial: "editorial_quality_flow" };
const SOURCE_NAME: Record<AgentSource, string> = { visual: "visual audit", editorial: "editorial review" };

export type KickoffFn = (flow: (typeof AGENT_FLOWS)[AgentSource], inputs: Record<string, unknown>, opts: { actor?: string; idempotencyKey?: string }) => Promise<{ run_id: string }>;
export type RunStatusFn = (runId: string) => Promise<{ status: string; error?: string | null }>;
export type ServiceDeps = { kickoff?: KickoffFn; runStatus?: RunStatusFn; agentOn?: () => Promise<boolean>; now?: Date };

async function defaultKickoff(): Promise<KickoffFn> {
  const { kickoff } = await import("@/lib/seo-agent/client");
  return (flow, inputs, opts) => kickoff(flow, inputs, opts);
}

async function defaultRunStatus(): Promise<RunStatusFn> {
  const { getRun: agentRun, AgentError } = await import("@/lib/seo-agent/client");
  return async (id) => {
    try {
      const r = await agentRun(id);
      return { status: r.status, error: r.error ?? null };
    } catch (err) {
      // The agent does not know the run (its records were lost): it will never report.
      if (err instanceof AgentError && err.status === 404) return { status: "lost", error: "the SEO agent has no record of the run" };
      throw err;
    }
  };
}

async function defaultAgentOn(): Promise<boolean> {
  const { orchestrator } = await import("@/lib/seo-agent/endpoint");
  return (await orchestrator()) !== "legacy";
}

export class QualityError extends Error {
  constructor(
    message: string,
    readonly status = 409,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

/** Every check of a source as unverified, and its images' audit rows when it is the visual audit. */
async function sourceUnverified(db: Db, run: QualityRun, source: AgentSource, why: string): Promise<QualityRun | null> {
  if (source === "visual") {
    const post = await loadPost(db, run.postId);
    const images = post ? await loadImages(db, post) : [];
    const rows = images.map((i) => auditRow(i, null, { model: null, flowRunId: run.agentRuns.visual ?? null, error: why }));
    await writeAudits(db, run.id, run.postId, rows);
    await writeChecks(db, run.id, rows.length ? visualChecks(rows, why) : missingAsUnverified([], "visual", why));
  } else {
    await writeChecks(db, run.id, missingAsUnverified([], "editorial", why));
  }
  return settleSource(db, run.id, source);
}

/**
 * Start a check run of a post (and its calendar item). Older runs of the post still waiting are cancelled. Returns the
 * run: complete at once when no agent source could start, else running.
 */
export async function startQualityRun(target: { postId: string; calendarId?: string | null }, opts: { trigger: QualityRun["trigger"]; actor: { label: string }; db?: Db; deps?: ServiceDeps }): Promise<QualityRun> {
  const db = opts.db ?? (await getDb());
  const deps = opts.deps ?? {};
  const settings = await getQualitySettings(db);
  const gathered = await gatherFacts(db, target, settings, deps.now ?? new Date());
  if (!gathered) throw new QualityError("The post does not exist or is in the trash.", 404);
  const { facts, hash, calendar } = gathered;
  const sources: AgentSource[] = ["visual", "editorial"];
  let run = await insertRun(db, { calendarId: calendar?.id ?? null, postId: facts.post.id, contentHash: hash, postVersion: facts.post.version, trigger: opts.trigger, requestedBy: opts.actor.label, pending: sources });
  // Phase 11: the claims are judged once, stored for the report, and read by the claim checks.
  const claims = claimsOf(facts);
  // KAN-161: each contradiction polarity found, by claim key and evidence reference (no article text in logs).
  for (const c of claims.filter((x) => x.method.startsWith("polarity_"))) {
    log.info("claim contradicted by evidence", { operation: "quality_claims", event: "claim_polarity_conflict", runId: run.id, claimKey: c.key, kind: c.method.slice("polarity_".length), confidence: c.confidence, evidenceRef: c.evidenceRef });
  }
  await writeClaims(db, run.id, facts.post.id, claims);
  await writeChecks(db, run.id, ruleChecks(facts, claims));
  const agentOn = await (deps.agentOn ?? defaultAgentOn)();
  const kickoff = deps.kickoff ?? (agentOn ? await defaultKickoff() : null);
  for (const source of sources) {
    if (!agentOn || !kickoff) {
      run = (await sourceUnverified(db, run, source, `The SEO agent is off (Settings → Integrations → SEO agent), so the ${SOURCE_NAME[source]} could not run.`)) ?? run;
      continue;
    }
    try {
      const inputs: Record<string, unknown> = { quality_run_id: run.id, post_id: facts.post.id, ...(calendar ? { calendar_id: calendar.id } : {}) };
      const started = await kickoff(AGENT_FLOWS[source], inputs, { actor: opts.actor.label, idempotencyKey: `quality:${run.id}:${source}` });
      await setAgentRun(db, run.id, source, started.run_id);
      run = { ...run, agentRuns: { ...run.agentRuns, [source]: started.run_id } };
    } catch (err) {
      const why = `The ${SOURCE_NAME[source]} could not start: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500);
      log.warn("quality source did not start", { operation: "quality_start", outcome: source, err });
      run = (await sourceUnverified(db, run, source, why)) ?? run;
    }
  }
  return (await getRun(db, run.id)) ?? run;
}

const ENDED = new Set(["succeeded", "failed", "cancelled", "timed_out", "paused_budget", "lost"]);

/**
 * A running check run whose agent run ended without reporting (failed, cancelled, out of time or budget, or
 * succeeded without a result) gets that source's checks as unverified. Returns the run as it now is.
 */
export async function pollRun(db: Db, run: QualityRun, deps: ServiceDeps = {}): Promise<QualityRun> {
  if (run.status !== "running") return run;
  const status = deps.runStatus ?? (await defaultRunStatus());
  let current: QualityRun = run;
  for (const source of run.pending) {
    const id = run.agentRuns[source];
    if (!id) {
      current = (await sourceUnverified(db, current, source, `The ${SOURCE_NAME[source]} has no flow run on record.`)) ?? current;
      continue;
    }
    let s: { status: string; error?: string | null };
    try {
      s = await status(id);
    } catch (err) {
      // The agent cannot be asked right now: keep waiting (the next tick asks again).
      log.warn("quality source status unknown", { operation: "quality_poll", outcome: source, err });
      continue;
    }
    if (!ENDED.has(s.status)) continue;
    // Read the run again: the source may have reported between the status call and now.
    const fresh = await getRun(db, run.id);
    if (!fresh || fresh.status !== "running" || !fresh.pending.includes(source)) {
      current = fresh ?? current;
      continue;
    }
    const why = `The ${SOURCE_NAME[source]} run ${id} ended ${s.status.replace("_", " ")} without reporting${s.error ? `: ${s.error}` : ""}.`.slice(0, 500);
    current = (await sourceUnverified(db, fresh, source, why)) ?? current;
  }
  return (await getRun(db, run.id)) ?? current;
}

/** The worker tick: every running check run, asked once (runs of posts not on the calendar included). */
export async function pollRunning(deps: ServiceDeps = {}): Promise<number> {
  const db = await getDb();
  let settled = 0;
  for (const run of await runningRuns(db)) {
    const after = await pollRun(db, run, deps);
    if (after.status !== "running") settled++;
  }
  return settled;
}

/** The post's current content hash (what a run's results and approval are about). Null when the post is gone. */
export async function currentHash(db: Db, postId: string): Promise<string | null> {
  const post = await loadPost(db, postId);
  if (!post) return null;
  return contentHash(post, await loadImages(db, post));
}

/** Every hash a run about the post as it is now may carry (facts.ts contentHashes). Null when the post is gone. */
export async function currentHashes(db: Db, postId: string): Promise<string[] | null> {
  const post = await loadPost(db, postId);
  if (!post) return null;
  return contentHashes(post, await loadImages(db, post));
}
