import Link from "@/components/admin/AdminLink";
import type { CostGroup, CostOverview, ItemCost } from "@/lib/editorial/costs";
import { calendarItemHref } from "@/lib/editorial/outcome-actions";

/**
 * KAN-159 (D-394): the read-only AI cost views. ItemCostDetails sits in a Calendar item's "AI cost" section,
 * CostOverviewDetails in the Results section's "AI cost" section. Plain lists, no tabs; bounded by the queries.
 */

/** Dollars with cents; a fraction of a cent keeps four places so a small run never reads as free. */
export const money = (v: number) => (v > 0 && v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

const STATUS: Record<string, string> = { succeeded: "succeeded", failed: "failed", timed_out: "timed out", cancelled: "cancelled", running: "running", queued: "queued", retrying: "retrying", paused_budget: "paused (budget)" };

function Groups({ title, groups, unit }: { title: string; groups: CostGroup[]; unit: string }) {
  if (!groups.length) return null;
  return (
    <div>
      <h4 className="text-xs font-semibold text-fg">{title}</h4>
      <ul className="mt-1 space-y-0.5 text-xs">
        {groups.map((g) => (
          <li key={g.key} className="flex justify-between gap-3 [overflow-wrap:anywhere]">
            <span>{g.key}</span>
            <span className="whitespace-nowrap tabular-nums">
              {money(g.usd)} · {g.count} {g.count === 1 ? unit : `${unit}s`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ItemCostDetails({ cost, tz }: { cost: ItemCost; tz: string }) {
  if (!cost.runs && !cost.directUsd) return <p>No AI work has been recorded for this item yet.</p>;
  const when = (v: string | null) => (v ? new Date(v).toLocaleString("en-GB", { timeZone: tz, dateStyle: "medium", timeStyle: "short" }) : "");
  return (
    <div className="space-y-3" data-testid="item-cost">
      <p>
        <span className="font-medium text-fg">{money(cost.totalUsd)}</span> over {cost.runs} {cost.runs === 1 ? "run" : "runs"}
        {cost.failedUsd > 0 && (
          <>
            , of which <span className="font-medium text-fg">{money(cost.failedUsd)}</span> went on failed work ({cost.failedRuns} failed {cost.failedRuns === 1 ? "run" : "runs"} and retried attempts)
          </>
        )}
        .{cost.directUsd > 0 && <> {money(cost.directUsd)} of it was model calls on this item&apos;s drafts outside a flow run.</>}
      </p>
      {cost.unledgeredUsd > 0 && <p className="text-xs text-fg-subtle">{money(cost.unledgeredUsd)} is on the runs&apos; own records but not in the per-call ledger (older Lab research, or calls that were not booked), so the models and agents below add up to less.</p>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Groups title="By flow" groups={cost.byFlow} unit="run" />
        <Groups title="By model" groups={cost.byModel} unit="call" />
        <Groups title="By crew agent" groups={cost.byAgent} unit="call" />
      </div>
      <div>
        <h4 className="text-xs font-semibold text-fg">Runs, newest first</h4>
        <ul className="mt-1 space-y-0.5 text-xs">
          {cost.recent.map((r) => (
            <li key={r.runId} className="[overflow-wrap:anywhere]">
              {r.child && <span className="text-fg-subtle">↳ </span>}
              <span className="text-fg">{r.flow}</span> · {STATUS[r.status] ?? r.status} · {when(r.startedAt)} · <span className="tabular-nums">{money(r.costUsd)}</span>
              {r.attemptsUsd > 0 && <span className="text-fg-subtle"> (incl. {money(r.attemptsUsd)} on earlier attempts)</span>}
            </li>
          ))}
        </ul>
        {cost.runs > cost.recent.length && <p className="mt-1 text-xs text-fg-subtle">The {cost.recent.length} newest of {cost.runs} runs. The totals count them all.</p>}
      </div>
      <p className="text-xs text-fg-subtle">From LiteLLM&apos;s prices on each call. Read-only: nothing here changes a budget.</p>
    </div>
  );
}

export function CostOverviewDetails({ cost, tz }: { cost: CostOverview; tz: string }) {
  const d = cost.drift;
  return (
    <div className="mt-3 space-y-3 text-sm text-fg-muted" data-testid="cost-overview">
      <p>
        <span className="font-medium text-fg">{money(cost.totalUsd)}</span> over {cost.runs} flow {cost.runs === 1 ? "run" : "runs"}; {money(cost.failedUsd)} went on failed work ({cost.failedRuns} failed {cost.failedRuns === 1 ? "run" : "runs"} and retried attempts).
        {cost.unattributedRuns > 0 && (
          <>
            {" "}
            {money(cost.unattributedUsd)} over {cost.unattributedRuns} {cost.unattributedRuns === 1 ? "run" : "runs"} belongs to no Calendar item or topic (site-wide jobs, reports, discovery).
          </>
        )}
        {cost.outsideRunsCalls > 0 && (
          <>
            {" "}
            {money(cost.outsideRunsUsd)} over {cost.outsideRunsCalls} {cost.outsideRunsCalls === 1 ? "call" : "calls"} was made outside flow runs (news, Ask and older calls).
          </>
        )}
      </p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <Groups title="By flow" groups={cost.byFlow} unit="run" />
        <Groups title="By model" groups={cost.byModel} unit="call" />
        <Groups title="By crew agent" groups={cost.byAgent} unit="call" />
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {cost.topItems.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold text-fg">Costliest Calendar items</h4>
            <ul className="mt-1 space-y-0.5 text-xs">
              {cost.topItems.map((i) => (
                <li key={i.calendarId} className="flex justify-between gap-3 [overflow-wrap:anywhere]">
                  <Link className="link" href={calendarItemHref(i.calendarId)}>
                    {i.title}
                  </Link>
                  <span className="whitespace-nowrap tabular-nums">{money(i.usd)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {cost.topTopics.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold text-fg">Costliest topics</h4>
            <ul className="mt-1 space-y-0.5 text-xs">
              {cost.topTopics.map((t) => (
                <li key={t.topicId} className="flex justify-between gap-3 [overflow-wrap:anywhere]">
                  <span>{t.title}</span>
                  <span className="whitespace-nowrap tabular-nums">{money(t.usd)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <p className="text-xs text-fg-subtle" data-testid="cost-drift">
        {d === null
          ? "Checked against LiteLLM's spend once a day; the first comparison shows after two daily readings."
          : d.comparable
            ? `Against LiteLLM (${d.scope}), ${new Date(d.from).toLocaleDateString("en-GB", { timeZone: tz })} to ${new Date(d.to).toLocaleDateString("en-GB", { timeZone: tz })}: LiteLLM counted ${money(d.litellmUsd)}, the ledger ${money(d.ledgerUsd)}, a difference of ${money(Math.abs(d.driftUsd))}${d.driftUsd > 0 ? " that LiteLLM counted and no call booked" : d.driftUsd < 0 ? " more in the ledger" : ""}.`
            : `The last daily check against LiteLLM could not compare the two readings (${d.reason === "reset" ? "the budget was reset between them" : d.reason === "scope_changed" ? "the budget read changed" : "LiteLLM's spend went down"}).`}{" "}
        A run linked to several items counts in each. Read-only: nothing here changes a budget.
      </p>
    </div>
  );
}
