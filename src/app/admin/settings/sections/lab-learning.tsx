import { runtimeEnv } from "@/lib/runtime-env";
import type { ReactNode } from "react";
import { Card, StatusPill, Table, td, th } from "@/components/admin/ui";
import type { Analysis, Problem } from "@/lib/lab-learning/analysis";
import { learningConfig, type LearningConfig } from "@/lib/lab-learning/config";
import { learningAnalysis, listProposals, type ProposalView } from "@/lib/lab-learning/store";
import { LabLearningDraftButton, LabLearningReview } from "./LabLearningActions";

/**
 * Settings → AI & SEO → Lab → Execution history (KAN-218, D-423): recurring problems from the Lab's run history and
 * the recipe improvement proposals drafted from them, expandable like the other Lab sections (no new page or tab),
 * admins only (the settings page is). Read-only except for drafting (with suggestions on) and reviewing proposals.
 * History rows are sanitised before they are stored; nothing here shows a secret, a path or an address.
 */

const KIND_PILL: Record<string, string> = { deterministic: "failed", transient: "warning", inconclusive: "not available" };
const PROPOSAL_PILL: Record<string, string> = { draft: "draft", reviewed: "approved", rejected: "rejected" };

function Section({ id, title, aside, children }: { id: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <details className="group">
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
          <h4 id={id} className="font-semibold text-fg">{title}</h4>
          {aside}
        </summary>
        <div className="mt-3 space-y-3">{children}</div>
      </details>
    </Card>
  );
}

const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${Math.round(v * 100)} %`);
const short = (d: string) => d.replace(/^sha256:/, "").slice(0, 12);

export type LabLearningData = {
  switches: Pick<LearningConfig, "suggestions" | "reuse" | "minSample" | "windowDays"> & { reuseMaxAgeHours: number };
  analysis: Analysis | null;
  proposals: ProposalView[];
  error: string | null;
};

function ProblemRow({ p, suggestions }: { p: Problem; suggestions: boolean }) {
  return (
    <tr>
      <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>
        <span className="text-fg">{p.context.recipeId} v{p.context.recipeVersion}</span>
        <span className="block text-xs text-fg-subtle">{p.context.environment} · toolchain {short(p.context.toolchainDigest)} · inputs {short(p.context.inputDigest)}</span>
        <span className="block text-xs text-fg-subtle">{p.failureClass}</span>
      </td>
      <td className={td}>
        <StatusPill status={KIND_PILL[p.kind] ?? "info"} label={p.intermittent ? "transient (intermittent)" : p.kind} />
      </td>
      <td className={td}>
        {p.frequency} of {p.kind === "inconclusive" ? p.runs.total : p.runs.decisive}
        <span className="block text-xs text-fg-subtle">{p.runs.passed} passed</span>
      </td>
      <td className={td}>
        {p.state === "insufficient_data" ? <StatusPill status="not available" label="insufficient data" /> : pct(p.confidence)}
        <span className="block text-xs text-fg-subtle">{p.note}</span>
      </td>
      <td className={td}>{p.actionable && suggestions ? <LabLearningDraftButton problemKey={p.key} /> : <span className="text-xs text-fg-subtle">{p.actionable ? "suggestions off" : "—"}</span>}</td>
    </tr>
  );
}

function ProposalItem({ p }: { p: ProposalView }) {
  const repro = p.reproducer as { replay?: string; runs?: unknown[]; inputsRedacted?: boolean; expect?: string };
  const change = p.change as { file?: string; summary?: string; suggestions?: string[] };
  return (
    <details className="rounded border border-line p-3">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-fg">{p.title}</span>
        <StatusPill status={PROPOSAL_PILL[p.status] ?? "info"} label={p.status} />
      </summary>
      <div className="mt-2 space-y-2 text-sm text-fg-muted">
        <p>{p.rationale}</p>
        <p className="text-xs text-fg-subtle">{change.summary} File: {change.file}.</p>
        {change.suggestions?.length ? (
          <ul className="list-disc space-y-1 pl-5 text-xs">
            {change.suggestions.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        ) : null}
        <p className="text-xs">
          Reproducer: {repro.runs?.length ?? 0} failing runs; {repro.expect}.{repro.inputsRedacted ? " Some inputs were redacted: take them from the original run." : ""}
        </p>
        {repro.replay && <pre className="overflow-x-auto rounded bg-surface-sunken p-2 text-xs">{repro.replay}</pre>}
        <p className="text-xs">Tests to add:</p>
        <ul className="list-disc space-y-1 pl-5 text-xs">
          {p.tests.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
        {p.status === "draft" ? <LabLearningReview id={p.id} /> : <p className="text-xs text-fg-subtle">{p.status} by {p.reviewedBy} {p.reviewedAt?.replace("T", " ").slice(0, 16)} UTC{p.reviewNote ? `: ${p.reviewNote}` : ""}</p>}
      </div>
    </details>
  );
}

export function LabLearningView({ data }: { data: LabLearningData }) {
  const { switches: s, analysis, proposals } = data;
  const problems = analysis?.problems ?? [];
  const actionable = problems.filter((p) => p.actionable).length;
  return (
    <div className="space-y-4" data-testid="lab-learning">
      <Section
        id="lab-learning"
        title={`Execution history (${analysis?.runs ?? 0} runs)`}
        aside={<StatusPill status={actionable ? "needs attention" : "ok"} label={actionable ? `${actionable} actionable` : "nothing actionable"} />}
      >
        <p className="text-sm text-fg-muted">
          Recipe runs of the last {s.windowDays} days, grouped by recipe version, environment, toolchain and inputs. Each recurring failure is deterministic (fails the same way every time), transient (a retry can change it, or the same inputs also pass: a flaky recipe) or inconclusive (nothing ran that judges the recipe), with how sure that is; below {s.minSample} decisive runs it says insufficient data. Ranked by frequency, confidence and impact. Nothing here changes a recipe.
        </p>
        <p className="text-xs text-fg-subtle">
          Suggestions: {s.suggestions ? "on" : "off (LAB_LEARNING_SUGGESTIONS is not on: nothing is drafted)"}. Evidence reuse: {s.reuse ? `on, evidence at most ${s.reuseMaxAgeHours} h old, exact matches only` : "off (LAB_EVIDENCE_REUSE is not on: every run runs)"}.
        </p>
        {data.error && <p className="text-sm text-fg-muted">{data.error}</p>}
        {analysis && analysis.flakyRecipes.length > 0 && (
          <p className="text-sm text-fg-muted">Flaky recipes: {analysis.flakyRecipes.map((f) => `${f.recipeId} v${f.recipeVersion}`).join(", ")}.</p>
        )}
        {problems.length > 0 ? (
          <Table head={<tr><th className={th}>Recipe and context</th><th className={th}>Kind</th><th className={th}>Runs</th><th className={th}>Confidence</th><th className={th}>Proposal</th></tr>}>
            {problems.slice(0, 25).map((p) => (
              <ProblemRow key={p.key} p={p} suggestions={s.suggestions} />
            ))}
          </Table>
        ) : (
          !data.error && <p className="text-sm text-fg-muted">No recurring problem in the history window.</p>
        )}
      </Section>
      <Section id="lab-learning-proposals" title={`Recipe proposals (${proposals.length})`} aside={<StatusPill status={proposals.some((p) => p.status === "draft") ? "review" : "ok"} label={`${proposals.filter((p) => p.status === "draft").length} to review`} />}>
        <p className="text-sm text-fg-muted">
          Drafts written from the history by fixed templates, each linked to the failing runs it is about, with a reproducer and the tests to add. Mark reviewed means a person will make the change as a pull request (a new recipe version); nothing is ever promoted or applied automatically.
        </p>
        {proposals.length ? proposals.map((p) => <ProposalItem key={p.id} p={p} />) : <p className="text-sm text-fg-muted">No proposal yet.</p>}
      </Section>
    </div>
  );
}

export async function loadLabLearning(): Promise<LabLearningData> {
  const cfg = learningConfig(await runtimeEnv());
  const switches = { suggestions: cfg.suggestions, reuse: cfg.reuse, reuseMaxAgeHours: cfg.reuseMaxAgeMs / 3600_000, minSample: cfg.minSample, windowDays: cfg.windowDays };
  try {
    const [{ analysis }, proposals] = await Promise.all([learningAnalysis({ cfg }), listProposals()]);
    return { switches, analysis, proposals, error: null };
  } catch {
    return { switches, analysis: null, proposals: [], error: "The execution history could not be read (is migration 0132 applied?)." };
  }
}
