import type { schema } from "@/db";
import { digestOf as specDigestOf, isRealCloudSpec } from "@/lib/lab-experiments/spec";
import { sanitizeText, toolchainDigestOf, type Outcome, type OutcomeInput } from "@/lib/lab-learning/outcomes";
import type { ReuseRequest } from "@/lib/lab-learning/reuse";
import type { FinishedRun } from "@/lib/lab/run-lifecycle";

/**
 * What a Lab cloud experiment run (lab_experiment_run, KAN-213) tells the execution history (KAN-218) and the cost
 * ledger (KAN-219), D-446. Pure: the lifecycle passes the run and its experiment.
 *
 * The run's own row is the truth: the outcome comes from the lifecycle's verdict, never from the workload's free-form
 * evidence. Its digests are the ones the lifecycle already checks: recipe = the approved specification's digest, inputs =
 * the generated source it applied, commands = the Terraform plan's digest. The Terraform runner states no image or tool
 * versions, so the toolchain digest is that of an unstated toolchain (the same for every experiment run). Cloud
 * experiment runs have no signed v3 envelope, so they carry no evidence id and reuse (reuse.ts) always refuses them with
 * "no signed evidence": a reused run is never invented.
 */

type Run = typeof schema.labExperimentRun.$inferSelect;
type Experiment = Pick<typeof schema.labExperiment.$inferSelect, "experimentId" | "recipeId" | "recipeVersion" | "approvedDigest" | "spec">;

const HEX = /^[0-9a-f]{64}$/;
const sha = (hex: string | null | undefined) => (hex && HEX.test(hex) ? `sha256:${hex}` : null);
const secs = (from: Date | null, to: Date | null) => (from && to ? Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000)) : null);

/** The toolchain the Terraform runner states: none (not a fabricated version). */
export const EXPERIMENT_TOOLCHAIN = toolchainDigestOf({ image: null, os: null, arch: null, tools: {} });
export const experimentEnvironment = (region: string) => `cloud/${region}/terraform`;

/** The lifecycle's verdict as an outcome and a failure class (outcomes.ts categories). */
export function experimentVerdict(run: Pick<Run, "outcome" | "workloadStartedAt">): { outcome: Outcome; failureClass: string | null } {
  switch (run.outcome) {
    case "succeeded":
      return { outcome: "passed", failureClass: null };
    case "timeout":
      return { outcome: "timeout", failureClass: "timeout:workload" };
    case "partial_apply":
      return { outcome: "error", failureClass: "setup_error" };
    case "cancelled":
      return { outcome: "inconclusive", failureClass: "no_observation" };
    case "crashed":
      return { outcome: "error", failureClass: "step_error:worker" };
    case "failed":
      // The workload ran and reported a failure, or the run failed before it (broker, gate, apply).
      return run.workloadStartedAt ? { outcome: "failed", failureClass: "output_mismatch:workload" } : { outcome: "error", failureClass: "setup_error" };
    default:
      return { outcome: "inconclusive", failureClass: "no_observation" };
  }
}

/** Whether this run stood in for itself with an earlier run's evidence (nothing ran, nothing to record or charge). */
export const wasReused = (run: Pick<Run, "evidence">) => !!(run.evidence as { reused?: unknown } | null)?.reused;

/** The run's outcome and cost link, for `labRunFinished`. */
export function experimentRunHistory(run: Run, exp: Experiment, site: string): FinishedRun {
  if (wasReused(run) || !run.outcome) return { outcome: null, link: null };
  const recipeDigest = sha(exp.approvedDigest);
  const inputDigest = sha(run.sourceDigest);
  const { outcome, failureClass } = experimentVerdict(run);
  const finishedAt = run.destroyStartedAt ?? run.workloadEndedAt ?? run.verifiedAt ?? run.updatedAt;
  const record: OutcomeInput | null =
    recipeDigest && inputDigest
      ? {
          runId: run.id,
          attempt: 1,
          site,
          recipeId: exp.recipeId,
          recipeVersion: exp.recipeVersion,
          recipeDigest,
          environment: experimentEnvironment(run.region),
          toolchainDigest: EXPERIMENT_TOOLCHAIN,
          inputDigest,
          commandDigest: sha(run.planDigest),
          outcome,
          failureClass,
          detail: sanitizeText(run.error ?? ""),
          inputs: {},
          inputsRedacted: false,
          subject: exp.experimentId,
          evidenceId: null,
          session: run.phase === "cleanup_failed" ? "quarantined" : "clean",
          startedAt: run.startedAt.toISOString(),
          finishedAt: finishedAt.toISOString(),
        }
      : null;
  // Cleanup time is known when this pass destroyed and verified the run; nothing applied needs no cleanup (0 s, true);
  // a run handed to recovery has an unknown cleanup time (null, never 0). The same value is sent again on every report
  // of the run (cleanup, then recovery), so the link stays unchanged and never conflicts.
  const cleanupSeconds = !run.applyStartedAt ? 0 : run.phase === "completed" && run.destroyStartedAt && run.destroyedAt ? secs(run.destroyStartedAt, run.verifiedAt) : null;
  return {
    outcome: record,
    link: {
      runId: run.id,
      experimentId: exp.experimentId,
      // The ledger attributes an experiment's runs to its Calendar item itself (store.ts loadLedger).
      articleId: null,
      configKey: `${exp.recipeId}@${exp.recipeVersion}`,
      model: null,
      controlsDigest: isRealCloudSpec(exp.spec) ? specDigestOf(exp.spec.controls) : null,
      flowRunIds: [],
      cleanupSeconds,
    },
  };
}

/** The reuse request for a run about to apply: every digest the history would record for it. */
export function experimentReuseRequest(exp: Experiment, run: Pick<Run, "region" | "sourceDigest">, plan: string, site: string): ReuseRequest | null {
  const recipeDigest = sha(exp.approvedDigest);
  const inputDigest = sha(run.sourceDigest);
  const commandDigest = sha(plan);
  if (!recipeDigest || !inputDigest || !commandDigest) return null;
  return { site, recipeId: exp.recipeId, recipeVersion: exp.recipeVersion, recipeDigest, environment: experimentEnvironment(run.region), toolchainDigest: EXPERIMENT_TOOLCHAIN, inputDigest, commandDigest };
}
