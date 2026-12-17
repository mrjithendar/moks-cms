import type { Problem } from "./analysis";
import { categoryOf, failureSignature, type OutcomeRecord } from "./outcomes";

/**
 * Recipe improvement proposals drafted from a ranked problem (KAN-218, D-423). Pure: no database, no network, no model.
 *
 * A proposal is text written by fixed templates from the problem's own facts: what fails, how often and how sure we
 * are, a reproducer (the recipe, version, digest, environment, toolchain and inputs to replay, and the failing runs),
 * the change a person could make, and the tests to add. It never edits a recipe and is never applied by code: recipes
 * are reviewed code in Git (seo-agent/app/data/lab_recipes, which refuses AI-generated recipes at load), so a reviewed
 * proposal becomes a pull request a person writes, bumping the recipe's version.
 */

export type ProposalDraft = {
  problemKey: string;
  recipeId: string;
  recipeVersion: number;
  recipeDigest: string;
  kind: "deterministic" | "transient";
  failureClass: string;
  title: string;
  rationale: string;
  change: { file: string; summary: string; suggestions: string[]; versionAfter: number };
  reproducer: {
    recipe: string;
    version: number;
    digest: string;
    site: string;
    environment: string;
    toolchainDigest: string;
    inputDigest: string;
    inputs: Record<string, unknown>;
    inputsRedacted: boolean;
    runs: { id: string; runId: string; attempt: number; outcome: string; at: string | null }[];
    replay: string;
    expect: string;
  };
  tests: string[];
  outcomeIds: string[];
  stats: { frequency: number; decisive: number; passed: number; confidence: number | null; rate: number | null; score: number };
};

const step = (failureClass: string) => failureClass.split(":").slice(-1)[0] ?? "";
const pct = (v: number | null) => (v === null ? "n/a" : `${Math.round(v * 100)} %`);
/** Shell-quoting for the replay line: single quotes, with any single quote closed and escaped. */
const sq = (s: string) => `'${s.replace(/'/g, `'"'"'`)}'`;

function suggestions(p: Problem): string[] {
  const s = step(p.failureClass);
  switch (categoryOf(p.failureClass)) {
    case "exit": {
      const code = p.failureClass.split(":")[1];
      return [
        `Step "${s}" exits ${code} on these inputs and this toolchain. Run the reproducer, read the step's output, and fix the step's argv or its inputs' validation so the recipe refuses inputs it cannot serve before it runs.`,
        `If exit ${code} is the tool's correct answer here, declare it with expect_exit on the step rather than treating it as a failure.`,
        "If a tool version changed underneath the recipe, pin the version that works in seo-agent/app/data/lab_tools.toml.",
      ];
    }
    case "output_mismatch":
      return [`Step "${s}" ran but its output or files did not match what the recipe expects. Compare the expectation (expect_stdout, expect_files, expect_text) with the reproducer's output and correct whichever is wrong.`];
    case "artifact_missing":
      return [`The run did not produce the declared artifact "${s}" (or it was over its size limit). Check the step that writes it (save_output, screenshot) and the recipe's [evidence] artifacts and limits.`];
    case "timeout":
      return [
        `Step "${s}" ran out of time ${p.intermittent ? "on some runs" : "on these runs"}. Add a wait_for on the condition the step depends on before acting, rather than waiting longer blindly.`,
        "If the work is legitimately slow, raise the step's timeout_s within the recipe's step_timeout_s (900 s at most, MAX_LIMITS), and say why in the pull request.",
      ];
    case "environment_unavailable":
    case "setup_error":
      return [
        "The Lab itself did not give the run what it needed (no answer, no workspace or display). This is a Lab or worker problem more than a recipe one: check the Lab page's worker and queue state at the times listed.",
        "If it only affects this recipe, check its display, browser and network requirements against the probe report.",
      ];
    default:
      return [
        `Step "${s}" could not be run ${p.intermittent ? "on some runs" : ""}. Check the step's isolation and helper requirements against the probe report at the times listed.`.replace(/\s+\./, "."),
      ];
  }
}

export function draftProposal(p: Problem, outcomes: OutcomeRecord[]): ProposalDraft {
  if (p.kind === "inconclusive") throw new Error("An inconclusive problem gets no recipe proposal: nothing ran that judges the recipe.");
  const kind = p.kind;
  const byId = new Map(outcomes.map((o) => [o.id, o]));
  const runs = p.outcomeIds.map((id) => byId.get(id)).filter((o): o is OutcomeRecord => !!o);
  const sample = runs[0];
  if (!sample) throw new Error("The problem's runs are not in the history.");
  const c = p.context;
  const what = kind === "deterministic" ? "fails every time" : p.intermittent ? "fails intermittently" : "fails in ways a retry can change";
  const signature = failureSignature(p.example);
  const replayInputs = JSON.stringify(sample.inputs);
  return {
    problemKey: p.key,
    recipeId: c.recipeId,
    recipeVersion: c.recipeVersion,
    recipeDigest: c.recipeDigest,
    kind,
    failureClass: p.failureClass,
    title: `${c.recipeId} v${c.recipeVersion} ${what}: ${p.failureClass}`.slice(0, 200),
    rationale: [
      `${p.frequency} of ${p.runs.decisive} decisive runs in one context (${c.environment}, the same toolchain and inputs) ended with ${p.failureClass}, and ${p.runs.passed} passed.`,
      `Failure rate ${pct(p.rate?.value ?? null)}, at least ${pct(p.confidence)} with 95 % confidence (Wilson).`,
      p.subjects > 1 ? `It affected ${p.subjects} different subjects.` : "",
      signature ? `Recurring detail: "${signature}".` : "",
    ]
      .filter(Boolean)
      .join(" "),
    change: {
      file: `seo-agent/app/data/lab_recipes/${c.recipeId}.toml`,
      summary: `A reviewed change to ${c.recipeId} as version ${c.recipeVersion + 1}, written by a person in a pull request. Nothing has been changed.`,
      suggestions: suggestions(p),
      versionAfter: c.recipeVersion + 1,
    },
    reproducer: {
      recipe: c.recipeId,
      version: c.recipeVersion,
      digest: c.recipeDigest,
      site: c.site,
      environment: c.environment,
      toolchainDigest: c.toolchainDigest,
      inputDigest: c.inputDigest,
      inputs: sample.inputs,
      inputsRedacted: sample.inputsRedacted,
      runs: runs.slice(0, 20).map((o) => ({ id: o.id, runId: o.runId, attempt: o.attempt, outcome: o.outcome, at: o.finishedAt ?? o.startedAt })),
      replay: `python3 -m app.execution.lab_recipe_runner --recipe ${c.recipeId} --inputs ${sq(replayInputs)} --out <dir>  # in a Lab Job on linux-lab with image toolchain ${c.toolchainDigest.slice(0, 19)}…`,
      expect: kind === "deterministic" ? `exits with ${p.failureClass} on every replay` : `ends with ${p.failureClass} on some replays (${pct(p.rate?.value ?? null)} of decisive runs so far)`,
    },
    tests: [
      `seo-agent/tests/test_lab_recipes.py: load ${c.recipeId} version ${c.recipeVersion + 1}, check it parses and plans on the probe report, and that its digest changed.`,
      `Replay the reproducer on linux-lab against version ${c.recipeVersion + 1}: ${kind === "deterministic" ? "it passes" : `it passes on at least ${Math.max(10, p.runs.decisive)} consecutive replays`} with the same inputs and toolchain.`,
      `tests/lab-learning.test.ts: a fixture of these runs followed by passing runs of version ${c.recipeVersion + 1}; the problem is no longer actionable for the new version.`,
    ],
    outcomeIds: runs.map((o) => o.id),
    stats: { frequency: p.frequency, decisive: p.runs.decisive, passed: p.runs.passed, confidence: p.confidence, rate: p.rate?.value ?? null, score: p.score },
  };
}
