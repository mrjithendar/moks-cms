import { runtimeEnv } from "@/lib/runtime-env";
import type { ReactNode } from "react";
import { Card, StatusPill, Table, td, th } from "@/components/admin/ui";
import { costConfig } from "@/lib/lab-cost/config";
import type { Estimate, Forecast } from "@/lib/lab-cost/forecast";
import type { Panel } from "@/lib/lab-cost/panel";
import { costOverview, type CostOverview } from "@/lib/lab-cost/store";
import type { PerSuccess, UnitCost } from "@/lib/lab-cost/units";
import { LabCostRecordForecast } from "./LabCostActions";

/**
 * Settings → AI & SEO → Lab → Cost forecasts (KAN-219, D-424): what Lab verifications cost (accrued and settled,
 * counted once, failed attempts included) and, with LAB_COST_FORECAST on, what an experiment being planned is forecast
 * to cost and take before it is approved. Expandable like the other Lab sections (no new page or tab), admins only
 * (the settings page is). Read-only except Record forecast. Unknown is shown as unknown, never as 0.
 */

const STATE_PILL: Record<string, { status: string; label: string }> = {
  forecast: { status: "ok", label: "forecast" },
  new_configuration: { status: "not available", label: "new configuration" },
  insufficient_history: { status: "not available", label: "insufficient history" },
  no_successful_history: { status: "warning", label: "no successful run yet" },
};
const INVOICE_PILL: Record<string, { status: string; label: string }> = {
  complete: { status: "ok", label: "complete" },
  lines_missing: { status: "warning", label: "lines missing" },
  lines_exceed: { status: "failed", label: "lines exceed total" },
};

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

const money = (v: number | null | undefined, cur: string | null | undefined) => (v === null || v === undefined || !cur ? "unknown" : `${v.toFixed(4)} ${cur}`);
const range = (e: Estimate | null | undefined, cur: string | null | undefined) => (!e ? "unknown" : `${money(e.point, cur)} (${e.low === null ? "unknown" : e.low.toFixed(4)} to ${e.high === null ? "unbounded" : e.high.toFixed(4)})`);
const mins = (e: Estimate | null | undefined) => (!e ? "unknown" : `${Math.round(e.point / 60)} min (${e.low === null ? "?" : Math.round(e.low / 60)} to ${e.high === null ? "unbounded" : Math.round(e.high / 60)})`);
const err = (v: number | null) => (v === null ? "—" : v.toFixed(4));
const costText = (c: UnitCost) => (c.state === "known" ? money(c.amount, c.currency) : `unknown: ${c.reason}`);
const perText = (p: PerSuccess) => (p.state === "value" ? money(p.amount, p.currency) : p.state === "no_successful_run" ? "no successful run yet" : "unknown");

function ForecastRow({ configKey, units, f }: { configKey: string; units: number; f: Forecast | null }) {
  const pill = f ? STATE_PILL[f.state]! : { status: "off", label: "forecasting off" };
  return (
    <tr>
      <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{configKey}<span className="block text-xs text-fg-subtle">{units} run group(s)</span></td>
      <td className={td}>
        <StatusPill status={pill.status} label={pill.label} />
        {f?.reason && <span className="block text-xs text-fg-subtle">{f.reason}</span>}
      </td>
      <td className={td}>{f?.state === "forecast" ? range(f.costPerSuccess, f.currency) : "—"}{f?.priceDate && <span className="block text-xs text-fg-subtle">prices of {f.priceDate}</span>}</td>
      <td className={td}>
        {f?.state === "forecast" ? (
          <>
            {f.method} · baseline MAE {err(f.evaluation.baseline.mae)}, candidate MAE {err(f.evaluation.candidate.mae)}
            <span className="block text-xs text-fg-subtle">{f.evaluation.evaluated} held-out of {f.evaluation.holdout}</span>
          </>
        ) : (
          "—"
        )}
      </td>
    </tr>
  );
}

function PanelItem({ p }: { p: Panel }) {
  const t = p.totals;
  return (
    <details className="rounded border border-line p-3">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-fg">{p.experimentId} · {p.configKey} · {p.verifications} verification(s)</span>
        <StatusPill status={p.manualReview ? "needs attention" : "ok"} label={p.manualReview ? "manual review" : "forecast ready"} />
      </summary>
      <div className="mt-2 space-y-2 text-sm text-fg-muted">
        <p>Approved static estimate: {p.staticEstimate.state === "approved" ? `${p.staticEstimate.amount.toFixed(4)} USD (${p.staticEstimate.source})` : `none (${p.staticEstimate.reason})`}</p>
        {p.forecasting && (
          <>
            <p>Forecast cost: {range(t?.cost, t?.currency)}; cloud part {range(t?.cloud, t?.currency)}; time {mins(t?.durationSeconds)}.</p>
            <p className="text-xs text-fg-subtle">Method {p.forecast?.method}; history {p.forecast?.history.known ?? 0} known, {p.forecast?.history.unknown ?? 0} unknown.</p>
          </>
        )}
        <p>
          Budget remaining: {p.budget.state === "ok" ? `${p.budget.remaining.toFixed(2)} USD (tenant ${p.budget.tenant})` : p.budget.reason}
          {p.budget.fits === false ? " — the upper bound is over it." : p.budget.fits === null ? " — not checked (unknown)." : ""}
        </p>
        {p.reasons.length > 0 && (
          <ul className="list-disc space-y-1 pl-5 text-xs">
            {p.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
        {p.suggestions.length > 0 && (
          <>
            <p className="text-xs">Cheaper equivalent configurations (advice only; a switch needs a new specification, approval and reservation):</p>
            <ul className="list-disc space-y-1 pl-5 text-xs">
              {p.suggestions.map((s) => (
                <li key={s.configKey}>
                  {s.configKey}: {range(s.perSuccess, t?.currency)} per success, saves {s.savingPerSuccess.toFixed(4)}; {s.withinBudget === true ? "within budget" : s.withinBudget === false ? "over budget" : "budget not checked"} (group {s.group})
                </li>
              ))}
            </ul>
          </>
        )}
        <LabCostRecordForecast experimentId={p.experimentId} config={p.configKey} />
      </div>
    </details>
  );
}

export type LabCostData = { data: CostOverview | null; forecasting: boolean; error: string | null };

export function LabCostView({ data: d }: { data: LabCostData }) {
  const o = d.data;
  const totals = o ? Object.entries(o.ledger.totals.byCurrency) : [];
  return (
    <div className="space-y-4" data-testid="lab-cost">
      <Section id="lab-cost" title={`Cost forecasts (${o?.ledger.units.length ?? 0} run groups)`} aside={<StatusPill status={d.forecasting ? "ok" : "off"} label={d.forecasting ? "forecasting on" : "static estimates"} />}>
        <p className="text-sm text-fg-muted">
          What Lab verifications cost: LiteLLM calls (each request once), cloud billing lines and settled invoices, by run group and article, failed attempts and retries included. Accrued estimates and settled charges are kept apart from forecasts, each with its currency and price date; a charge invoiced in delayed partial lines counts once. Missing prices are unknown, never zero.
        </p>
        <p className="text-xs text-fg-subtle">
          Forecasting: {d.forecasting ? `on, a forecast needs ${o?.minHistory ?? 5} run groups with a known cost` : "off (LAB_COST_FORECAST is not on): the approved static estimate is shown and unknown costs need manual review"}.
          {o && ` Lab runs of the last ${o.windowDays} days; ${o.ledger.unlinkedRuns} run(s) not attributed yet; ${o.ledger.totals.unknown} charge(s) unknown.`}
        </p>
        {d.error && <p className="text-sm text-fg-muted">{d.error}</p>}
        {totals.length > 0 && (
          <p className="text-sm text-fg-muted">
            {totals.map(([cur, t]) => `${cur}: accrued ${t.accrued.toFixed(4)}, settled ${t.settled.toFixed(4)}`).join("; ")}.
          </p>
        )}
        {o && o.configs.length > 0 && (
          <Table head={<tr><th className={th}>Configuration</th><th className={th}>State</th><th className={th}>Per successful verification</th><th className={th}>Error against baseline</th></tr>}>
            {o.configs.map((c) => (
              <ForecastRow key={c.configKey} configKey={c.configKey} units={c.units} f={c.forecast} />
            ))}
          </Table>
        )}
        {o?.pooled && o.pooled.evaluated > 0 && (
          <p className="text-xs text-fg-subtle">All configurations, time-separated: baseline MAE {err(o.pooled.baseline.mae)} (MAPE {err(o.pooled.baseline.mape)}), candidate MAE {err(o.pooled.candidate.mae)} (MAPE {err(o.pooled.candidate.mape)}) over {o.pooled.evaluated} held-out run groups.</p>
        )}
        {o && o.ledger.articles.length > 0 && (
          <Table head={<tr><th className={th}>Article</th><th className={th}>Runs</th><th className={th}>Cost</th><th className={th}>Per successful verification</th></tr>}>
            {o.ledger.articles.slice(0, 25).map((a) => (
              <tr key={a.articleId}>
                <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{a.articleId}</td>
                <td className={td}>{a.runs} ({a.attempts} attempts, {a.successes} passed)</td>
                <td className={td}>{costText(a.cost)}</td>
                <td className={td}>{perText(a.perSuccess)}</td>
              </tr>
            ))}
          </Table>
        )}
        {o && o.ledger.invoices.length > 0 && (
          <Table head={<tr><th className={th}>Invoice</th><th className={th}>Total</th><th className={th}>Lines</th><th className={th}>State</th></tr>}>
            {o.ledger.invoices.slice(0, 25).map((i) => (
              <tr key={i.invoiceId}>
                <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{i.invoiceId}<span className="block text-xs text-fg-subtle">{i.provider} · prices of {i.priceDate}</span></td>
                <td className={td}>{money(i.total, i.currency)}</td>
                <td className={td}>{i.lines} ({money(i.linesTotal, i.currency)})</td>
                <td className={td}><StatusPill status={INVOICE_PILL[i.state]!.status} label={INVOICE_PILL[i.state]!.label} /></td>
              </tr>
            ))}
          </Table>
        )}
      </Section>
      <Section id="lab-cost-approval" title={`Before approval (${o?.panels.length ?? 0} experiments being planned)`} aside={<StatusPill status={o?.panels.some((p) => p.manualReview) ? "needs attention" : "ok"} label={`${o?.panels.filter((p) => p.manualReview).length ?? 0} for manual review`} />}>
        <p className="text-sm text-fg-muted">
          For each experiment not yet approved: the forecast cost and time for its planned rounds with an interval, the Phase 31 budget still free for its tenant, and cheaper configurations a reviewed equivalence group allows with the same benchmark controls. Nothing here reserves or approves; budgets and hard limits apply as always.
        </p>
        {o?.panels.length ? o.panels.map((p) => <PanelItem key={p.experimentId} p={p} />) : <p className="text-sm text-fg-muted">No experiment is being planned.</p>}
        {o && o.recorded.length > 0 && (
          <p className="text-xs text-fg-subtle">
            Recorded forecasts: {o.recorded.slice(0, 5).map((r) => `${r.experimentId} ${r.state === "forecast" ? `${r.point} ${r.currency}` : "unknown"} (${r.method}, ${r.createdAt.slice(0, 10)})`).join("; ")}.
          </p>
        )}
      </Section>
    </div>
  );
}

export async function loadLabCost(): Promise<LabCostData> {
  const forecasting = costConfig(await runtimeEnv()).forecasting;
  try {
    return { data: await costOverview(), forecasting, error: null };
  } catch {
    return { data: null, forecasting, error: "The cost ledger could not be read (is migration 0133 applied?)." };
  }
}
