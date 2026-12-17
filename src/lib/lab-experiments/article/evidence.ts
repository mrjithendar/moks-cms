/**
 * Phase 38 (KAN-217, D-434): the evidence a Lab cloud experiment gives the writing flows, and the checks that hold an
 * article built on it.
 *
 *   Calendar item ── lab_experiment.calendar_item_id ──▶ newest run ─▶ its raw results ─▶ current valid summary
 *
 * `experimentEvidence` turns that chain into what `draft_topic_flow` passes to the existing CrewAI writer and checks
 * the draft against: one fact per measured figure (with its unit, sample count and interval), the comparisons the
 * analysis could make, cost projections kept apart from measured spend, what could not be concluded, the methodology,
 * limitations, scope and the reproduction route. Nothing here is a model's output: every number comes from the
 * stored summary, which was computed from append-only raw records.
 *
 * It is `blocked` (and the flow writes nothing) when the run did not finish with a verified, empty teardown, when Lab
 * resources of the experiment are still alive, when the summary is not valid or was invalidated, when the generator
 * now produces different source than the run used, or when the billing lines no longer match the measured spend the
 * summary recorded. Its `digest` covers every figure and the run, summary and source it came from: a draft stores
 * it, and any later change to the data or the code makes the draft's evidence stale (`labArticleHold`), so its
 * claims are checked again before anyone can publish it. Simulated (fixture) runs are labelled and never publishable.
 */
import { runtimeEnv } from "@/lib/runtime-env";
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import type { Distribution } from "../benchmark/stats";
import type { Cell, Summary } from "../benchmark/analysis";
import { rowsOf } from "@/db/rows";
import { isRealCloudSpec } from "../spec";
import { generateSource } from "../generator/generate";

export const EVIDENCE_VERSION = "lab-article-evidence/v1";

export type EvidenceFact = { ref: string; claim: string; evidence: string };
/** An approved chart of this run, rendered from the current summary and checked against the raw records (D-418). */
export type EvidenceChart = { assetId: string; caption: string; altText: string; contentType: string | null };

/**
 * Cloud-backed drafting (KAN-217's rollback switch): LAB_EVIDENCE_DRAFTS=on lets draft_topic_flow write a Lab-linked
 * Calendar item from its experiment. Off (the default), such an item gets no evidence and the flow stops with a note,
 * so the article is written by hand; Lab-linked articles keep needing a person's approval either way.
 */
export function labDraftingEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.LAB_EVIDENCE_DRAFTS === "on";
}
export type ExperimentEvidence = {
  version: typeof EVIDENCE_VERSION;
  /** disabled: cloud-backed drafting is switched off (LAB_EVIDENCE_DRAFTS), nothing else is given. */
  status: "ready" | "blocked" | "disabled";
  experimentId: string;
  title: string;
  runId: string | null;
  summaryId: string | null;
  /** simulated: a fixture run (CI, end-to-end test); live: a real cloud run. Only live evidence may be published. */
  mode: "live" | "simulated";
  digest: string;
  blockers: string[];
  scope: string[];
  facts: EvidenceFact[];
  /** Cost per million requests: estimates from a dated price list, never measurements. */
  projections: EvidenceFact[];
  inconclusive: string[];
  methodology: string[];
  limitations: string[];
  /** Not part of the digest: approving another chart does not change the figures. */
  charts: EvidenceChart[];
  cost: { measuredUsd: number | null; billingLines: number; reconciled: boolean; basis: string | null; note: string };
  teardown: { verifiedAt: string | null; residualResources: number };
  reproduction: { command: string; publication: { status: string; prUrl: string | null; mergeSha: string | null } | null };
};

/** `sourceDigest`: what the generator produces now for the experiment (no validation run: only the digest matters). */
export type EvidenceDeps = { db?: Db; sourceDigest?: (spec: unknown) => string; env?: Record<string, string | undefined> };

const currentSourceDigest = (spec: unknown): string => {
  if (!isRealCloudSpec(spec)) throw new Error("The stored specification is not a real cloud experiment.");
  return generateSource(spec).manifest.sourceDigest;
};

const RUNTIME_NAME = { go: "Go", py: "Python" } as const;
const METRICS: { key: "billedMs" | "durationMs" | "initMs" | "clientMs" | "maxMemoryMb"; label: string; unit: string }[] = [
  { key: "billedMs", label: "billed duration", unit: "ms" },
  { key: "durationMs", label: "duration", unit: "ms" },
  { key: "initMs", label: "init duration", unit: "ms" },
  { key: "clientMs", label: "client latency", unit: "ms" },
  { key: "maxMemoryMb", label: "max memory used", unit: "MB" },
];

const num = (x: number) => String(Math.round(x * 1000) / 1000);
const ci = (c: [number, number] | null, unit: string) => (c ? ` (95 % CI ${num(c[0])} to ${num(c[1])} ${unit})` : "");

/** One measured figure per metric and cell, worded so the claim, its unit and its sample count travel together. */
function cellFacts(summaryId: string, cell: Cell): EvidenceFact[] {
  const out: EvidenceFact[] = [];
  const where = `${RUNTIME_NAME[cell.runtime]}, ${cell.memoryMb} MB, payload ${cell.payload}, ${cell.start} start`;
  for (const m of METRICS) {
    const d = cell[m.key] as Distribution | null;
    if (!d || !d.n || d.p50 === null || d.mean === null) continue;
    const parts = [`median ${m.label} ${num(d.p50)} ${m.unit}${ci(d.p50Ci95, m.unit)}`, `mean ${num(d.mean)} ${m.unit}${ci(d.meanCi95, m.unit)}`];
    if (d.p95 !== null) parts.push(`p95 ${num(d.p95)} ${m.unit}`);
    if (d.p99 !== null) parts.push(`p99 ${num(d.p99)} ${m.unit}`);
    out.push({
      ref: `exp:${summaryId.slice(0, 8)}:${cell.runtime}-${cell.memoryMb}-${cell.payload}-${cell.start}:${m.key}`,
      claim: `Measured in the Lab (${where}): ${parts.join(", ")}, from ${d.n} sample${d.n === 1 ? "" : "s"}.`,
      evidence: `${where}: n=${d.n}, p50=${d.p50} ${m.unit}, mean=${d.mean} ${m.unit}${d.p95 !== null ? `, p95=${d.p95} ${m.unit}` : ""}${d.p99 !== null ? `, p99=${d.p99} ${m.unit}` : ""}, min=${d.min} ${m.unit}, max=${d.max} ${m.unit}.`,
    });
  }
  return out;
}

export function digestOf(e: Omit<ExperimentEvidence, "digest">): string {
  const { version, status, experimentId, runId, summaryId, mode, blockers, scope, facts, projections, inconclusive, methodology, limitations, cost, teardown } = e;
  return createHash("sha256").update(JSON.stringify({ version, status, experimentId, runId, summaryId, mode, blockers, scope, facts, projections, inconclusive, methodology, limitations, cost, teardown })).digest("hex");
}

/** The evidence of one experiment, for the writer and the checks. Never throws for missing data: it says what is missing. */
export async function experimentEvidence(experimentId: string, deps: EvidenceDeps = {}): Promise<ExperimentEvidence | null> {
  const db = deps.db ?? (await getDb());
  const [exp] = await db.select().from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, experimentId));
  if (!exp) return null;

  const blockers: string[] = [];
  const base: Omit<ExperimentEvidence, "digest"> = {
    version: EVIDENCE_VERSION,
    status: "blocked",
    experimentId,
    title: exp.title,
    runId: null,
    summaryId: null,
    mode: "live",
    blockers,
    scope: [],
    facts: [],
    projections: [],
    inconclusive: [],
    methodology: [],
    limitations: [],
    charts: [],
    cost: { measuredUsd: null, billingLines: 0, reconciled: false, basis: null, note: "" },
    teardown: { verifiedAt: null, residualResources: 0 },
    reproduction: { command: `./reproduce.sh  # from the reviewed moks-lab bundle of ${experimentId}`, publication: null },
  };
  const done = () => ({ ...base, status: blockers.length ? ("blocked" as const) : ("ready" as const), digest: digestOf({ ...base, status: blockers.length ? "blocked" : "ready" }) });

  const [run] = await db.select().from(schema.labExperimentRun).where(eq(schema.labExperimentRun.experimentId, experimentId)).orderBy(desc(schema.labExperimentRun.startedAt)).limit(1);
  if (!run) {
    blockers.push("The experiment has not run yet.");
    return done();
  }
  base.runId = run.id;
  base.mode = (run.evidence as Record<string, unknown> | null)?.simulated === true ? "simulated" : "live";
  base.teardown.verifiedAt = run.verifiedAt ? run.verifiedAt.toISOString() : null;
  if (run.phase !== "completed" || run.outcome !== "succeeded" || !run.verifiedAt) blockers.push(`The newest run did not finish with a verified teardown (phase ${run.phase}, outcome ${run.outcome ?? "none"}).`);
  else if (!Array.isArray(run.inventoryAfter) || run.inventoryAfter.length > 0) blockers.push("The newest run's teardown did not verify an empty inventory.");
  const [alive] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.labCloudResource)
    .where(and(eq(schema.labCloudResource.experimentId, experimentId), notInArray(schema.labCloudResource.state, ["deleted", "gone"])));
  base.teardown.residualResources = Number(alive?.n ?? 0);
  if (base.teardown.residualResources) blockers.push(`${base.teardown.residualResources} cloud resource(s) of this experiment are not deleted: cleanup is not verified.`);

  const raws = await db.select({ id: schema.labBenchmarkRaw.id }).from(schema.labBenchmarkRaw).where(eq(schema.labBenchmarkRaw.runId, run.id));
  const [summaryRow] = raws.length
    ? await db
        .select()
        .from(schema.labBenchmarkSummary)
        .where(and(inArray(schema.labBenchmarkSummary.rawId, raws.map((r) => r.id)), ne(schema.labBenchmarkSummary.status, "invalidated")))
        .orderBy(desc(schema.labBenchmarkSummary.createdAt))
        .limit(1)
    : [];
  if (!summaryRow) {
    blockers.push("The newest run has no current benchmark summary (none was made, or it was invalidated).");
    return done();
  }
  base.summaryId = summaryRow.id;
  const summary = summaryRow.summary as Summary;
  if (summaryRow.status !== "valid" || summary.status !== "valid") blockers.push(`The benchmark summary was rejected: ${summary.rejections.join("; ") || "see the summary"}.`);

  try {
    if ((deps.sourceDigest ?? currentSourceDigest)(exp.spec) !== run.sourceDigest) blockers.push("The generator now produces different source than the run used: the experiment must run again before an article can rely on it.");
  } catch (e) {
    blockers.push(`The experiment's source could not be checked: ${(e as Error).message.slice(0, 200)}`);
  }

  // Cost: measured spend is what the billing lines say; the summary recorded the same total when it was made.
  const [spend] = await db
    .select({ usd: sql<string | null>`sum(${schema.labCloudCharge.amountUsd})`, n: sql<number>`count(*)::int` })
    .from(schema.labCloudCharge)
    .where(eq(schema.labCloudCharge.experimentId, experimentId));
  const lines = Number(spend?.n ?? 0);
  const now = lines ? Math.round(Number(spend?.usd ?? 0) * 1e6) / 1e6 : null;
  const recorded = summary.cost?.measured ? Math.round(summary.cost.measured.usd * 1e6) / 1e6 : null;
  base.cost = { measuredUsd: now, billingLines: lines, reconciled: now === recorded, basis: summary.cost?.basis ?? null, note: summary.cost?.note ?? "" };
  if (now !== recorded) blockers.push(`The billing lines (${now ?? "none"} USD) no longer match the measured spend the summary recorded (${recorded ?? "none"} USD): analyse the run again.`);

  const c = summary.configuration;
  base.scope = [
    `Region ${c.region}, ${c.architecture}, concurrency ${c.concurrency}.`,
    `Memory sizes measured: ${c.memoryMb.join(", ")} MB. Payloads: ${c.payloads.join(", ")}.`,
    `Runtimes: ${c.runtimes.py} (Python) and ${c.runtimes.go} (Go). Source ${c.build.sourceDigest.slice(0, 12)}.`,
    `${summary.counts.ok} successful requests of ${summary.counts.planned} planned (${summary.counts.observedCold} cold, ${summary.counts.observedWarm} warm).`,
  ];
  base.facts = summary.cells.flatMap((cell) => cellFacts(summaryRow.id, cell));
  for (const cmp of summary.comparisons) {
    const inconclusive = cmp.goMinusPyMs === null || (cmp.ci95 !== null && cmp.ci95[0] <= 0 && cmp.ci95[1] >= 0);
    if (inconclusive) base.inconclusive.push(cmp.reading);
    else base.facts.push({ ref: `exp:${summaryRow.id.slice(0, 8)}:cmp-${cmp.memoryMb}-${cmp.payload}-${cmp.start}`, claim: cmp.reading, evidence: `Go minus Python mean billed duration ${num(cmp.goMinusPyMs!)} ms, 95 % CI ${cmp.ci95![0]} to ${cmp.ci95![1]} ms.` });
  }
  if (now !== null) base.facts.push({ ref: `exp:${summaryRow.id.slice(0, 8)}:spend`, claim: `Measured spend for the whole experiment: ${now} USD, from ${lines} billing line${lines === 1 ? "" : "s"}.`, evidence: `Billing lines recorded for ${experimentId}: ${lines}, total ${now} USD.` });
  base.projections = (summary.cost?.estimates ?? []).map((x) => ({
    ref: `exp:${summaryRow.id.slice(0, 8)}:est-${x.runtime}-${x.memoryMb}-${x.payload}`,
    claim: `Projected (an estimate, not a measurement): about ${x.perMillionUsd} USD per million warm requests for ${RUNTIME_NAME[x.runtime]} at ${x.memoryMb} MB, payload ${x.payload}.`,
    evidence: `${summary.cost.basis ?? "Estimate."} ${RUNTIME_NAME[x.runtime]}, ${x.memoryMb} MB, ${x.payload}: ${x.perMillionUsd} USD per million.`,
  }));
  base.inconclusive.push(...summary.flags.map((f) => f.detail));
  base.methodology = [...summary.methodology];
  base.limitations = [...summary.limitations, ...(base.mode === "simulated" ? ["These figures come from a simulated fixture run, not a real cloud trial."] : [])];

  const [pub] = await db.select().from(schema.labPublication).where(and(eq(schema.labPublication.experimentId, experimentId), eq(schema.labPublication.runId, run.id))).orderBy(desc(schema.labPublication.createdAt)).limit(1);
  const charts = await db
    .select()
    .from(schema.labMediaAsset)
    .where(and(eq(schema.labMediaAsset.runId, run.id), eq(schema.labMediaAsset.kind, "chart"), eq(schema.labMediaAsset.status, "approved")))
    .orderBy(desc(schema.labMediaAsset.approvedAt));
  base.charts = charts
    .filter((c) => (c.source as { summary?: string }).summary === summaryRow.id)
    .slice(0, 12)
    .map((c) => ({ assetId: c.id, caption: c.caption ?? "", altText: c.altText ?? "", contentType: c.contentType }));
  if (pub) base.reproduction.publication = { status: pub.status, prUrl: pub.prUrl, mergeSha: pub.mergeSha };
  return done();
}

/** The evidence of the experiment linked to a Calendar item, or null when none is. */
export async function experimentEvidenceForCalendar(calendarItemId: string, deps: EvidenceDeps = {}): Promise<ExperimentEvidence | null> {
  const db = deps.db ?? (await getDb());
  const [exp] = await db
    .select({ experimentId: schema.labExperiment.experimentId })
    .from(schema.labExperiment)
    .where(and(eq(schema.labExperiment.calendarItemId, calendarItemId), ne(schema.labExperiment.status, "cancelled")))
    .orderBy(desc(schema.labExperiment.createdAt))
    .limit(1);
  if (!exp) return null;
  if (!labDraftingEnabled(await runtimeEnv(deps.env))) {
    const off = await experimentEvidence(exp.experimentId, { ...deps, db });
    if (!off) return null;
    const blockers = ["Cloud-backed drafting is switched off (LAB_EVIDENCE_DRAFTS): write this article by hand from the Lab experiment."];
    const view = { ...off, status: "disabled" as const, blockers, facts: [], projections: [], inconclusive: [], charts: [] };
    return { ...view, digest: digestOf(view) };
  }
  return experimentEvidence(exp.experimentId, { ...deps, db });
}

/** What the writer stores in its document: enough to tell later whether the evidence it wrote from still holds. */
export type DraftEvidenceRef = { experimentId: string; runId: string | null; summaryId: string | null; digest: string; mode: "live" | "simulated" };

export function draftEvidenceRef(doc: Record<string, unknown> | null | undefined): DraftEvidenceRef | null {
  const v = doc?.lab_experiment as Record<string, unknown> | undefined;
  if (!v || typeof v.experimentId !== "string" || typeof v.digest !== "string") return null;
  return { experimentId: v.experimentId, runId: typeof v.runId === "string" ? v.runId : null, summaryId: typeof v.summaryId === "string" ? v.summaryId : null, digest: v.digest, mode: v.mode === "simulated" ? "simulated" : "live" };
}

/** Why a draft written from experiment evidence may not be used as it is now; [] when it may. */
export async function draftEvidenceProblems(ref: DraftEvidenceRef, deps: EvidenceDeps = {}): Promise<string[]> {
  const now = await experimentEvidence(ref.experimentId, deps);
  if (!now) return [`The Lab experiment ${ref.experimentId} no longer exists.`];
  if (now.status !== "ready") return now.blockers.map((b) => `Lab experiment: ${b}`);
  if (now.digest !== ref.digest) return ["The Lab experiment's data, source or cost changed after this draft was written: its figures must be written again from the current evidence."];
  return [];
}

/**
 * The publication hold for a Calendar item whose article is built on a Lab experiment: it always needs a person's
 * approval (never Fully automated publishing), simulated evidence is never published, and evidence that changed or
 * no longer holds stops it.
 */
export async function labArticleHold(calendarItemId: string, deps: EvidenceDeps = {}): Promise<{ linked: boolean; problems: string[] }> {
  const db = deps.db ?? (await getDb());
  const [exp] = await db
    .select({ id: schema.labExperiment.experimentId })
    .from(schema.labExperiment)
    .where(and(eq(schema.labExperiment.calendarItemId, calendarItemId), ne(schema.labExperiment.status, "cancelled")))
    .limit(1);
  if (!exp) return { linked: false, problems: [] };
  const [row] = rowsOf<{ document: unknown }>(await db.execute(sql`select document from seo_drafts where calendar_id::text = ${calendarItemId} and kind = 'new_article' order by created_at desc limit 1`));
  const doc = (typeof row?.document === "string" ? JSON.parse(row.document) : row?.document) as Record<string, unknown> | undefined;
  const ref = draftEvidenceRef(doc);
  if (!ref) return { linked: true, problems: ["The article is linked to a Lab experiment but its draft was not written from the experiment's evidence."] };
  const problems = await draftEvidenceProblems(ref, { ...deps, db });
  if (ref.mode === "simulated") problems.push("The article was written from a simulated Lab run: only evidence from a real, owner-approved cloud trial can be published.");
  const [pub] = ref.runId
    ? await db.select({ status: schema.labPublication.status }).from(schema.labPublication).where(and(eq(schema.labPublication.experimentId, ref.experimentId), eq(schema.labPublication.runId, ref.runId))).orderBy(desc(schema.labPublication.createdAt)).limit(1)
    : [];
  if (pub?.status !== "merged") problems.push("The experiment's reproduction bundle is not merged in moks-lab yet, so the article's source link cannot be verified.");
  return { linked: true, problems };
}
