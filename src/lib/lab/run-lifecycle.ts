import { runtimeEnv } from "@/lib/runtime-env";
import { ZodError, type z } from "zod";
import type { Db } from "@/db";
import { costConfig } from "@/lib/lab-cost/config";
import type { runLinkInput } from "@/lib/lab-cost/store";
import { learningConfig } from "@/lib/lab-learning/config";
import { outcomeFromRecipeEvidence, type OutcomeInput } from "@/lib/lab-learning/outcomes";
import type { ReuseDecision, ReuseRequest } from "@/lib/lab-learning/reuse";
import { log } from "@/lib/log";
import { PostError } from "@/lib/posts";
import { siteOrigin } from "@/lib/seo-intel/urls";
import { parseEnvelope } from "./signed-evidence";

/**
 * Where a finished Lab run reaches the Phase 39 history and the Phase 40 cost ledger (KAN-218, KAN-219, D-446).
 * Server only.
 *
 * - `labRunFinished` is called by the Lab run lifecycle when a run ends (passed, failed, timed out, cancelled,
 *   crashed): it appends the run's sanitised outcome (`recordOutcome`) and links the run for cost (`linkRun`). Both are
 *   idempotent per run (a run reported twice counts once; a different attribution of a linked run is refused, 409, and
 *   only logged here). Nothing here may fail the run: every error becomes a structured warning and a state in the
 *   report.
 * - `reuseBeforeDispatch` is asked before a new verification is dispatched (`findReusableEvidence`, every
 *   compatibility, freshness and provenance rule of reuse.ts). It fails closed: off, an error or a refusal all mean
 *   "run it".
 * - `recipeRunFinished` is the same seam for a recipe run whose signed evidence was just ingested (evidence-ingest.ts):
 *   only an accepted, countersigned envelope with the runner's own evidence document is recorded.
 *
 * Switches (runtime settings, read on every call; none is new):
 * - outcomes are recorded while any of LAB_LEARNING_SUGGESTIONS, LAB_EVIDENCE_REUSE or LAB_COST_FORECAST is on (the
 *   history is the input of both features); with all three off nothing is recorded;
 * - runs are linked for cost only with LAB_COST_FORECAST on;
 * - evidence reuse is asked only with LAB_EVIDENCE_REUSE on (off: no database read, the run runs).
 */

export type LabSwitches = { record: boolean; link: boolean; reuse: boolean };

export function labSwitches(env: Record<string, string | undefined>): LabSwitches {
  const learning = learningConfig(env);
  const cost = costConfig(env);
  return { record: learning.suggestions || learning.reuse || cost.forecasting, link: cost.forecasting, reuse: learning.reuse };
}

/** This site's host, the `site` of every outcome and reuse request (evidence from another site never verifies). */
export const siteHost = (env: Record<string, string | undefined>) => siteOrigin(env).host;

export type RunLink = z.input<typeof runLinkInput>;
export type FinishedRun = {
  /** The sanitised outcome to append; null when the run is not comparable (no recipe, no digests). */
  outcome: OutcomeInput | null;
  /** The run's cost attribution; null when it has none. */
  link: RunLink | null;
};
export type FinishedReport = {
  outcome: "recorded" | "duplicate" | "off" | "not_comparable" | "failed";
  outcomeId?: string;
  link: "linked" | "unchanged" | "off" | "none" | "conflict" | "failed";
};

type Deps = {
  db?: Db;
  env?: Record<string, string | undefined>;
  /** Who links the run (lab_cost_run_link.recorded_by). */
  by?: string;
  /** Test seams: the library calls (defaults: lab-learning/store and lab-cost/store). */
  recordOutcome?: (input: OutcomeInput, deps: { db?: Db }) => Promise<{ id: string; duplicate: boolean }>;
  linkRun?: (raw: RunLink, deps: { db?: Db; by?: string }) => Promise<{ created: boolean }>;
  findReusableEvidence?: (req: ReuseRequest, deps: { db?: Db; env?: Record<string, string | undefined>; now?: Date }) => Promise<ReuseDecision>;
  now?: Date;
};

const errorType = (e: unknown) => (e instanceof ZodError ? "ZodError" : e instanceof PostError ? `PostError${e.status}` : ((e as Error)?.name ?? "Error"));

function warn(msg: string, operation: string, runId: string, e: unknown) {
  log.warn(msg, { event: "lab_run_history_skipped", operation, outcome: "error", errorType: errorType(e), runId: runId.slice(0, 120), detail: String((e as Error)?.message ?? e).slice(0, 200) });
}

/** Record a finished run's outcome and link it for cost, as the switches allow. Never throws. */
export async function labRunFinished(run: FinishedRun, deps: Deps = {}): Promise<FinishedReport> {
  const report: FinishedReport = { outcome: "off", link: "off" };
  let sw: LabSwitches;
  try {
    sw = labSwitches(await runtimeEnv(deps.env));
  } catch (e) {
    warn("lab run history skipped: settings unreadable", "lab_run_finished", run.outcome?.runId ?? run.link?.runId ?? "", e);
    return report;
  }
  if (sw.record) {
    if (!run.outcome) report.outcome = "not_comparable";
    else {
      try {
        const record = deps.recordOutcome ?? (await import("@/lib/lab-learning/store")).recordOutcome;
        const r = await record(run.outcome, { db: deps.db });
        report.outcome = r.duplicate ? "duplicate" : "recorded";
        report.outcomeId = r.id;
      } catch (e) {
        report.outcome = e instanceof PostError && e.status === 422 ? "not_comparable" : "failed";
        warn("lab run outcome not recorded", "lab_run_outcome", run.outcome.runId, e);
      }
    }
  }
  if (sw.link) {
    if (!run.link) report.link = "none";
    else {
      try {
        const link = deps.linkRun ?? (await import("@/lib/lab-cost/store")).linkRun;
        report.link = (await link(run.link, { db: deps.db, by: deps.by })).created ? "linked" : "unchanged";
      } catch (e) {
        report.link = e instanceof PostError && e.status === 409 ? "conflict" : "failed";
        warn("lab run not linked for cost", "lab_run_cost_link", run.link.runId, e);
      }
    }
  }
  return report;
}

/**
 * Whether an earlier run's signed evidence may stand in for the verification about to be dispatched. Fails closed:
 * with LAB_EVIDENCE_REUSE off it reads nothing and answers "reuse is off"; an error answers "no earlier run" (run it).
 */
export async function reuseBeforeDispatch(req: ReuseRequest, deps: Deps = {}): Promise<ReuseDecision> {
  try {
    const env = await runtimeEnv(deps.env);
    if (!labSwitches(env).reuse) return { reuse: false, reason: "reuse is off" };
    const find = deps.findReusableEvidence ?? (await import("@/lib/lab-learning/store")).findReusableEvidence;
    return await find(req, { db: deps.db, env, now: deps.now });
  } catch (e) {
    warn("lab evidence reuse not checked: the run runs", "lab_evidence_reuse", req.recipeId, e);
    return { reuse: false, reason: "no earlier run" };
  }
}

type Rec = Record<string, unknown>;
const obj = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const FLOW_RUN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

/**
 * A recipe run whose signed evidence was just posted (POST /internal/seo-agent/lab/evidence) with the runner's own
 * evidence document (`recipeEvidence`, moks.lab.recipe-evidence/1) and, optionally, the flow run whose LiteLLM calls
 * served it (`flowRunId`). Recorded only when the envelope was accepted and countersigned (its provenance is proven)
 * and the document names the same recipe digest as the signed envelope. Never throws; never changes the answer.
 */
export async function recipeRunFinished(body: unknown, ingested: { ok: boolean; evidenceId?: string; replay?: boolean }, deps: Deps = {}): Promise<FinishedReport | null> {
  try {
    const b = obj(body);
    if (b.recipeEvidence === undefined) return null;
    const envelope = parseEnvelope(b.envelope);
    if (!envelope || !ingested.ok || !ingested.evidenceId) return { outcome: "not_comparable", link: "none" };
    const env = await runtimeEnv(deps.env);
    const doc = obj(b.recipeEvidence);
    const recipe = obj(doc.recipe);
    const outcome = recipe.digest === envelope.recipe_digest ? outcomeFromRecipeEvidence(doc, { site: siteHost(env), runId: envelope.job.uid, attempt: envelope.job.attempt, envelope, evidenceId: ingested.evidenceId }) : null;
    const flowRunId = typeof b.flowRunId === "string" && FLOW_RUN.test(b.flowRunId) ? b.flowRunId : null;
    const link: RunLink | null = outcome
      ? {
          runId: outcome.runId,
          articleId: envelope.subject.article_id,
          configKey: `${outcome.recipeId}@${outcome.recipeVersion}`,
          flowRunIds: flowRunId ? [flowRunId] : [],
          // The envelope says whether the Job was deleted, not how long cleanup took: unknown, never 0.
          cleanupSeconds: null,
        }
      : null;
    return await labRunFinished({ outcome, link }, { ...deps, env, by: deps.by ?? "lab:evidence" });
  } catch (e) {
    warn("lab recipe run history skipped", "lab_recipe_run_finished", "", e);
    return { outcome: "failed", link: "failed" };
  }
}
