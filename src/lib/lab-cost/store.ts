import { runtimeEnv } from "@/lib/runtime-env";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "@/lib/audit";
import { tenantUsage } from "@/lib/lab-cloud/spend";
import { digestOf, isRealCloudSpec } from "@/lib/lab-experiments/spec";
import { PostError } from "@/lib/posts";
import { costConfig, type CostConfig } from "./config";
import { forecastConfig, pooledEvaluation, type Forecast } from "./forecast";
import { checkInvoices, llmLines, reconcile, SOURCES, totals, type AccruedLine, type Attribution, type Charge, type InvoiceCheck, type SettledLine } from "./ledger";
import { buildPanel, type BudgetView, type EquivalenceGroup, type Panel, type StaticEstimate } from "./panel";
import { articleCosts, buildUnits, type ArticleCost, type Attempt, type RunLink, type Unit } from "./units";

/**
 * Storage and reads for Lab cost forecasting (KAN-219, D-424). Server only.
 *
 * Reads join what already exists, nothing is copied: LiteLLM usage (seo_llm_usage, deduplicated by request id), Phase
 * 31 billing lines (lab_cloud_charge, stored once per line id), Phase 39 run outcomes (lab_execution_outcome: attempts,
 * retries, runtimes), Phase 32 experiments (lab_experiment: article, recipe, controls, planned rounds) and Phase 31
 * budgets and reservations. Phase 26's stage ledger (seo_stage_executions.cost_usd) is the same LiteLLM spend and is
 * deliberately not added, or it would count twice.
 *
 * Writes: `recordInvoice` (settled charges, idempotent per invoice and line), `linkRun` (the Lab Manager's seam that
 * attributes a run; not wired yet) and `recordForecast` (what an admin was shown before approval). Each is audited
 * where a person acts. Nothing here reserves, approves, spends, provisions or calls a provider.
 *
 * Phase 35 seam: `CostSource` lets another phase add accrued lines (for example a media or benchmark stage priced
 * elsewhere) without changing the ledger; pass it in `sources`. Its lines are reconciled like any other.
 */

type Who = { id?: string | null; label: string };
export type CostSource = { id: string; accrued: (ctx: { db: Db; links: RunLink[]; now: Date }) => Promise<AccruedLine[]> };
export type CostDeps = { db?: Db; cfg?: CostConfig; now?: Date; sources?: CostSource[]; groups?: EquivalenceGroup[] };

const num = (v: unknown) => Number(v ?? 0);
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

export type Ledger = {
  links: RunLink[];
  charges: Charge[];
  units: Unit[];
  articles: ArticleCost[];
  invoices: InvoiceCheck[];
  totals: ReturnType<typeof totals>;
  unlinkedRuns: number;
  unattributed: number;
  duplicates: { llm: number; accrued: number; settled: number };
};

/** The reconciled ledger for the window: charges, units (cost per success), articles and invoice checks. */
export async function loadLedger(deps: CostDeps = {}): Promise<Ledger> {
  const db = deps.db ?? (await getDb());
  const cfg = deps.cfg ?? costConfig(await runtimeEnv());
  const now = deps.now ?? new Date();
  const since = new Date(now.getTime() - cfg.windowDays * 86_400_000);
  const linkRows = await db.select().from(schema.labCostRunLink);
  const experimentIds = [...new Set(linkRows.map((l) => l.experimentId).filter(Boolean) as string[])];
  const experiments = experimentIds.length ? await db.select({ experimentId: schema.labExperiment.experimentId, calendarItemId: schema.labExperiment.calendarItemId }).from(schema.labExperiment).where(inArray(schema.labExperiment.experimentId, experimentIds)) : [];
  const articleOfExperiment = new Map(experiments.map((e) => [e.experimentId, e.calendarItemId]));
  const links: RunLink[] = linkRows.map((l) => ({
    runId: l.runId,
    experimentId: l.experimentId,
    // An experiment planned for a Calendar item (Phase 32) attributes its runs to that article unless the run says otherwise.
    articleId: l.articleId ?? (l.experimentId ? (articleOfExperiment.get(l.experimentId) ?? null) : null),
    configKey: l.configKey,
    model: l.model,
    controlsDigest: l.controlsDigest,
    flowRunIds: l.flowRunIds ?? [],
    cleanupSeconds: l.cleanupSeconds,
  }));
  const runIds = links.map((l) => l.runId);
  const outcomeRows = runIds.length
    ? await db
        .select({ runId: schema.labExecutionOutcome.runId, attempt: schema.labExecutionOutcome.attempt, outcome: schema.labExecutionOutcome.outcome, startedAt: schema.labExecutionOutcome.startedAt, finishedAt: schema.labExecutionOutcome.finishedAt })
        .from(schema.labExecutionOutcome)
        .where(and(inArray(schema.labExecutionOutcome.runId, runIds), gte(schema.labExecutionOutcome.recordedAt, since)))
    : [];
  const attempts: Attempt[] = outcomeRows.map((o) => ({ runId: o.runId, attempt: o.attempt, outcome: o.outcome, startedAt: iso(o.startedAt), finishedAt: iso(o.finishedAt) }));

  const linkOf = new Map(links.map((l) => [l.runId, l]));
  const servedBy = new Map<string, RunLink>();
  for (const l of links) for (const f of l.flowRunIds) servedBy.set(f, l);
  const attribute = (runId: string | null): Attribution => {
    const l = (runId && (linkOf.get(runId) ?? servedBy.get(runId))) || null;
    return { runId: l?.runId ?? runId, experimentId: l?.experimentId ?? null, articleId: l?.articleId ?? null };
  };
  const usageIds = [...new Set([...runIds, ...links.flatMap((l) => l.flowRunIds)])];
  const usage = usageIds.length
    ? rowsOf<{ id: string; request_id: string | null; run_id: string | null; model: string; at: string; cost_usd: number; tokens: number }>(
        await db.execute(sql`select id::text as id, request_id, run_id, model, at, cost_usd::float8 as cost_usd, (input_tokens + output_tokens)::int as tokens
          from seo_llm_usage where run_id in (${sql.join(usageIds.map((r) => sql`${r}`), sql`, `)})`),
      )
    : [];
  const llm = llmLines(
    usage.map((u) => ({ id: u.id, requestId: u.request_id, runId: u.run_id, model: u.model, at: iso(u.at)!, costUsd: num(u.cost_usd), tokens: num(u.tokens) })),
    attribute,
  );
  const cloudRows = experimentIds.length ? await db.select().from(schema.labCloudCharge).where(inArray(schema.labCloudCharge.experimentId, experimentIds)) : [];
  const cloud: AccruedLine[] = cloudRows.map((c) => ({ key: `cloud:${c.billingLineId}`, source: "cloud", runId: null, experimentId: c.experimentId, articleId: c.experimentId ? (articleOfExperiment.get(c.experimentId) ?? null) : null, amount: num(c.amountUsd), currency: "USD", priceDate: c.usageDate }));
  const extra: AccruedLine[] = [];
  for (const s of deps.sources ?? []) extra.push(...(await s.accrued({ db, links, now })));

  const invoiceRows = await db.select().from(schema.labCostInvoice);
  const lineRows = await db.select().from(schema.labCostInvoiceLine);
  const header = new Map(invoiceRows.map((i) => [i.invoiceId, i]));
  const settled: SettledLine[] = lineRows.map((l) => {
    const inv = header.get(l.invoiceId)!;
    const who = l.runId || l.experimentId ? attribute(l.runId) : { runId: null, experimentId: null, articleId: null };
    return {
      invoiceId: l.invoiceId,
      lineId: l.lineId,
      settlesKey: l.settlesKey,
      source: l.source as SettledLine["source"],
      runId: who.runId,
      experimentId: l.experimentId ?? who.experimentId,
      articleId: l.articleId ?? who.articleId ?? (l.experimentId ? (articleOfExperiment.get(l.experimentId) ?? null) : null),
      amount: num(l.amount),
      currency: inv.currency,
      priceDate: inv.priceDate,
      final: l.final,
    };
  });
  const rec = reconcile([...llm.lines, ...cloud, ...extra], settled);
  const built = buildUnits(attempts, links, rec.charges);
  return {
    links,
    charges: rec.charges,
    units: built.units,
    articles: articleCosts(built.units, built.unattributedCharges.filter((c) => c.articleId)),
    invoices: checkInvoices(
      invoiceRows.map((i) => ({ invoiceId: i.invoiceId, provider: i.provider, currency: i.currency, total: num(i.total), priceDate: i.priceDate })),
      settled,
    ),
    totals: totals(rec.charges),
    unlinkedRuns: built.unlinkedRuns,
    unattributed: built.unattributedCharges.filter((c) => !c.articleId).length,
    duplicates: { llm: llm.duplicates, accrued: rec.duplicates.accrued, settled: rec.duplicates.settled },
  };
}

/** The Phase 31 budget still free for a tenant: the smallest of the per-experiment limit and today's and this month's rest. */
export async function budgetFor(db: Db, accountId: string | null, now: Date): Promise<BudgetView> {
  if (!accountId) return { state: "no_account", reason: "No sandbox account is chosen for the experiment, so no budget applies yet." };
  const [account] = await db.select({ scope: schema.labCloudAccount.scope }).from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, accountId));
  if (!account) return { state: "no_account", reason: "The experiment's sandbox account is not recorded." };
  const [b] = await db.select().from(schema.labCloudBudget).where(eq(schema.labCloudBudget.tenant, account.scope));
  if (!b) return { state: "no_budget", reason: `No budget is set for tenant ${account.scope}: nothing can be reserved.` };
  const used = await tenantUsage(db, account.scope, now);
  const r = (v: number) => Math.max(0, Math.round(v * 1e4) / 1e4);
  const remainingToday = r(num(b.dailyUsd) - used.day);
  const remainingMonth = r(num(b.monthlyUsd) - used.month);
  return { state: "ok", tenant: account.scope, currency: "USD", perExperiment: num(b.experimentUsd), remainingToday, remainingMonth, remaining: Math.min(num(b.experimentUsd), remainingToday, remainingMonth) };
}

/** The approved static estimate: the estimate a Phase 31 reservation holds (set at reservation or by an admin's review). */
export async function staticEstimateFor(db: Db, experimentId: string): Promise<StaticEstimate> {
  const [r] = await db.select().from(schema.labCloudReservation).where(eq(schema.labCloudReservation.experimentId, experimentId));
  if (!r) return { state: "none", reason: "No spend reservation exists for this experiment yet." };
  if (r.estimateUsd === null || !["reserved", "stopped", "released"].includes(r.status)) return { state: "none", reason: `The reservation is ${r.status} and has no approved estimate.` };
  return { state: "approved", amount: num(r.estimateUsd), currency: "USD", source: `Phase 31 reservation (${r.status})` };
}

/** The pre-approval panel for one experiment. Read-only. `configKey` defaults to the experiment's recipe@version. */
export async function experimentPanel(experimentId: string, deps: CostDeps & { configKey?: string; ledger?: Ledger } = {}): Promise<Panel> {
  const db = deps.db ?? (await getDb());
  const cfg = deps.cfg ?? costConfig(await runtimeEnv());
  const now = deps.now ?? new Date();
  const [row] = await db.select().from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, experimentId));
  if (!row) throw new PostError("No such experiment.", 404);
  if (!isRealCloudSpec(row.spec)) throw new PostError("The stored specification is not a cloud experiment specification.", 422);
  const spec = row.spec;
  const configKey = deps.configKey ?? `${row.recipeId}@${row.recipeVersion}`;
  if (!/^[a-z0-9][a-z0-9@._:/-]{1,119}$/.test(configKey)) throw new PostError("config: recipe@version, optionally /model, lowercase.", 422);
  const ledger = deps.ledger ?? (await loadLedger({ ...deps, db, cfg, now }));
  return buildPanel({
    experiment: { experimentId, status: row.status, recipeId: row.recipeId, recipeVersion: row.recipeVersion, controlsDigest: digestOf(spec.controls), verifications: Math.max(1, spec.repeats.independentRounds) },
    configKey,
    units: ledger.units,
    cfg,
    groups: deps.groups,
    budget: await budgetFor(db, row.accountId, now),
    staticEstimate: await staticEstimateFor(db, experimentId),
  });
}

export type ForecastView = { id: string; experimentId: string; configKey: string; method: string; state: string; currency: string | null; priceDate: string | null; verifications: number; point: number | null; low: number | null; high: number | null; durationSeconds: number | null; createdBy: string | null; createdAt: string };
const forecastView = (r: typeof schema.labCostForecast.$inferSelect): ForecastView => ({
  id: r.id,
  experimentId: r.experimentId,
  configKey: r.configKey,
  method: r.method,
  state: r.state,
  currency: r.currency,
  priceDate: r.priceDate,
  verifications: r.verifications,
  point: r.point === null ? null : num(r.point),
  low: r.low === null ? null : num(r.low),
  high: r.high === null ? null : num(r.high),
  durationSeconds: r.durationSeconds === null ? null : num(r.durationSeconds),
  createdBy: r.createdBy,
  createdAt: r.createdAt.toISOString(),
});

/**
 * Keep what the panel shows now as a forecast (the `forecast` kind of amount), apart from accrued and settled costs, so
 * it can later be set against what was charged. Unknown stays unknown: no number is stored for it. Audited.
 */
export async function recordForecast(who: Who, experimentId: string, deps: CostDeps & { configKey?: string } = {}): Promise<{ forecast: ForecastView; panel: Panel }> {
  const db = deps.db ?? (await getDb());
  const panel = await experimentPanel(experimentId, { ...deps, db });
  const f = panel.forecast;
  const known = panel.forecasting ? !!(f?.state === "forecast" && panel.totals?.cost) : panel.staticEstimate.state === "approved";
  const values = panel.forecasting
    ? {
        method: f!.method,
        currency: known ? panel.totals!.currency : null,
        priceDate: known ? panel.totals!.priceDate : null,
        point: known ? String(panel.totals!.cost!.point) : null,
        low: known && panel.totals!.cost!.low !== null ? String(panel.totals!.cost!.low) : null,
        high: known && panel.totals!.cost!.high !== null ? String(panel.totals!.cost!.high) : null,
        durationSeconds: known && panel.totals!.durationSeconds ? String(panel.totals!.durationSeconds.point) : null,
      }
    : { method: "static", currency: known ? "USD" : null, priceDate: null, point: known ? String((panel.staticEstimate as { amount: number }).amount) : null, low: null, high: null, durationSeconds: null };
  const basis = {
    perSuccess: f?.costPerSuccess ?? null,
    history: f?.history ?? null,
    evaluation: f ? { holdout: f.evaluation.holdout, evaluated: f.evaluation.evaluated, baseline: f.evaluation.baseline, candidate: f.evaluation.candidate, better: f.evaluation.better } : null,
    budget: panel.budget,
    manualReview: panel.manualReview,
    reasons: panel.reasons,
  };
  const row = await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(schema.labCostForecast)
      .values({ experimentId, configKey: panel.configKey, state: known ? "forecast" : "unknown", verifications: panel.verifications, basis, createdBy: who.label, ...values })
      .returning();
    await audit(who, "lab.cost.forecast.record", experimentId, { config: panel.configKey, method: values.method, state: saved!.state, point: values.point, currency: values.currency, manualReview: panel.manualReview }, { db: tx });
    return saved!;
  });
  return { forecast: forecastView(row), panel };
}

export async function listForecasts(deps: { db?: Db; experimentId?: string; limit?: number } = {}): Promise<ForecastView[]> {
  const db = deps.db ?? (await getDb());
  const rows = await db
    .select()
    .from(schema.labCostForecast)
    .where(deps.experimentId ? eq(schema.labCostForecast.experimentId, deps.experimentId) : undefined)
    .orderBy(desc(schema.labCostForecast.createdAt))
    .limit(deps.limit ?? 20);
  return rows.map(forecastView);
}

const text = (max: number) => z.string().trim().min(1).max(max);
export const invoiceInput = z
  .object({
    invoiceId: text(200),
    provider: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, "provider: lowercase letters, digits and hyphens"),
    currency: z.string().regex(/^[A-Z]{3}$/, "currency: an ISO 4217 code such as USD"),
    total: z.number().finite().min(-10_000_000).max(10_000_000),
    priceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "priceDate: YYYY-MM-DD"),
    lines: z
      .array(
        z
          .object({
            lineId: text(200),
            settlesKey: text(220).nullable().optional(),
            source: z.enum(SOURCES),
            experimentId: text(80).nullable().optional(),
            runId: text(200).nullable().optional(),
            articleId: text(80).nullable().optional(),
            amount: z.number().finite().min(-10_000_000).max(10_000_000),
            final: z.boolean().optional(),
          })
          .strict(),
      )
      .max(5000),
  })
  .strict();

/**
 * Record a settled invoice and its lines. Idempotent: the same invoice again adds nothing; a line id already stored
 * with other figures, or the same invoice id with another currency, total or price date, is refused (409) rather than
 * silently kept or replaced: a correction is a new line. Delayed lines of a known invoice are added when they arrive.
 * Money is not moved: this only records what a provider charged. Admins only (the route); audited.
 */
export async function recordInvoice(who: Who, raw: unknown, deps: { db?: Db } = {}): Promise<{ invoiceId: string; recorded: number; duplicates: number }> {
  const input = invoiceInput.parse(raw);
  const ids = input.lines.map((l) => l.lineId);
  if (new Set(ids).size !== ids.length) throw new PostError("The same line id appears twice in this invoice.", 422);
  const db = deps.db ?? (await getDb());
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(schema.labCostInvoice).where(eq(schema.labCostInvoice.invoiceId, input.invoiceId)).for("update");
    if (existing && (existing.currency !== input.currency || existing.provider !== input.provider || existing.priceDate !== input.priceDate || Math.abs(num(existing.total) - input.total) > 1e-6))
      throw new PostError("This invoice id is recorded with another provider, currency, total or price date; record a correction as a new invoice.", 409);
    if (!existing) await tx.insert(schema.labCostInvoice).values({ invoiceId: input.invoiceId, provider: input.provider, currency: input.currency, total: String(input.total), priceDate: input.priceDate, recordedBy: who.label });
    let recorded = 0;
    const conflicts: string[] = [];
    for (const l of input.lines) {
      const values = { invoiceId: input.invoiceId, lineId: l.lineId, settlesKey: l.settlesKey ?? null, source: l.source, experimentId: l.experimentId ?? null, runId: l.runId ?? null, articleId: l.articleId ?? null, amount: String(l.amount), final: l.final ?? false };
      const ins = await tx.insert(schema.labCostInvoiceLine).values(values).onConflictDoNothing().returning({ id: schema.labCostInvoiceLine.id });
      if (ins.length) {
        recorded += 1;
        continue;
      }
      const [prev] = await tx.select().from(schema.labCostInvoiceLine).where(and(eq(schema.labCostInvoiceLine.invoiceId, input.invoiceId), eq(schema.labCostInvoiceLine.lineId, l.lineId)));
      if (prev && (Math.abs(num(prev.amount) - l.amount) > 1e-6 || prev.settlesKey !== values.settlesKey || prev.final !== values.final || prev.source !== values.source)) conflicts.push(l.lineId);
    }
    if (conflicts.length) throw new PostError(`Line(s) ${conflicts.slice(0, 5).join(", ")} are recorded with other figures; record a correction as a new line.`, 409, conflicts);
    const duplicates = input.lines.length - recorded;
    await audit(who, "lab.cost.invoice.record", input.invoiceId, { provider: input.provider, currency: input.currency, total: input.total, priceDate: input.priceDate, recorded, duplicates }, { db: tx, severity: "notice" });
    return { invoiceId: input.invoiceId, recorded, duplicates };
  });
}

export const runLinkInput = z
  .object({
    runId: text(200),
    experimentId: z.string().regex(/^[a-z0-9][a-z0-9-]{2,47}$/).nullable().optional(),
    articleId: text(80).nullable().optional(),
    configKey: z.string().regex(/^[a-z0-9][a-z0-9@._:/-]{1,119}$/),
    model: text(120).nullable().optional(),
    controlsDigest: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
    flowRunIds: z.array(text(200)).max(50).optional(),
    cleanupSeconds: z.number().int().min(0).max(7 * 86_400).nullable().optional(),
  })
  .strict();

/**
 * The seam where the Lab Manager attributes a run (not wired yet, D-424). Idempotent: the same link again changes
 * nothing; a different attribution for a run already linked is refused (409), so costs never move silently.
 */
export async function linkRun(raw: z.input<typeof runLinkInput>, deps: { db?: Db; by?: string } = {}): Promise<{ created: boolean }> {
  const l = runLinkInput.parse(raw);
  const db = deps.db ?? (await getDb());
  const values = { runId: l.runId, experimentId: l.experimentId ?? null, articleId: l.articleId ?? null, configKey: l.configKey, model: l.model ?? null, controlsDigest: l.controlsDigest ?? null, flowRunIds: l.flowRunIds ?? [], cleanupSeconds: l.cleanupSeconds ?? null, recordedBy: deps.by ?? null };
  const ins = await db.insert(schema.labCostRunLink).values(values).onConflictDoNothing().returning({ runId: schema.labCostRunLink.runId });
  if (ins.length) return { created: true };
  const [prev] = await db.select().from(schema.labCostRunLink).where(eq(schema.labCostRunLink.runId, l.runId));
  const same = prev && prev.experimentId === values.experimentId && prev.articleId === values.articleId && prev.configKey === values.configKey && prev.controlsDigest === values.controlsDigest && prev.cleanupSeconds === values.cleanupSeconds && JSON.stringify(prev.flowRunIds ?? []) === JSON.stringify(values.flowRunIds);
  if (!same) throw new PostError("This run is attributed differently already; costs are never moved silently.", 409);
  return { created: false };
}

export type CostOverview = {
  forecasting: boolean;
  minHistory: number;
  windowDays: number;
  ledger: Omit<Ledger, "charges" | "links"> & { charges: number; recent: Charge[] };
  configs: { configKey: string; units: number; forecast: Forecast | null }[];
  pooled: ReturnType<typeof pooledEvaluation> | null;
  panels: Panel[];
  recorded: ForecastView[];
};

/** Everything the Lab page shows: the ledger, per-configuration forecasts (when on), panels for experiments being planned. */
export async function costOverview(deps: CostDeps = {}): Promise<CostOverview> {
  const db = deps.db ?? (await getDb());
  const cfg = deps.cfg ?? costConfig(await runtimeEnv());
  const now = deps.now ?? new Date();
  const ledger = await loadLedger({ ...deps, db, cfg, now });
  const keys = [...new Set(ledger.units.map((u) => u.configKey))].sort();
  const configs = keys.map((configKey) => ({ configKey, units: ledger.units.filter((u) => u.configKey === configKey).length, forecast: cfg.forecasting ? forecastConfig(configKey, ledger.units, cfg) : null }));
  const planning = await db
    .select({ experimentId: schema.labExperiment.experimentId })
    .from(schema.labExperiment)
    .where(inArray(schema.labExperiment.status, ["draft", "waiting_for_prerequisites", "ready_for_approval"]))
    .orderBy(desc(schema.labExperiment.updatedAt))
    .limit(10);
  const panels: Panel[] = [];
  for (const p of planning) {
    try {
      panels.push(await experimentPanel(p.experimentId, { ...deps, db, cfg, now, ledger }));
    } catch {
      // A specification that cannot be read is shown on the experiment itself (Phase 32), not here.
    }
  }
  const { charges, links, ...rest } = ledger;
  void links;
  return {
    forecasting: cfg.forecasting,
    minHistory: cfg.minHistory,
    windowDays: cfg.windowDays,
    ledger: { ...rest, charges: charges.length, recent: charges.filter((c) => c.status !== "accrued").slice(0, 25) },
    configs,
    pooled: cfg.forecasting ? pooledEvaluation(configs.map((c) => c.forecast).filter((f): f is Forecast => !!f)) : null,
    panels,
    recorded: await listForecasts({ db }),
  };
}

