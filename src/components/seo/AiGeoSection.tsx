import { ApiButton } from "@/components/seo/ApiButton";
import { Badge } from "@/components/seo/badges";
import { AI_PROVIDER_LABEL, AI_PROVIDERS, type AiProvider } from "@/lib/seo-intel/ai-visibility";
import type { geoOverview } from "@/lib/seo-intel/ai-geo/store";
import { describeRate, type VisibilityGroup } from "@/lib/seo-intel/ai-geo/visibility";
import { AiGeoControls } from "./AiGeoControls";

/**
 * AI visibility → "Measured visibility" (KAN-223, D-428): the recomputed visibility with its numerators, denominators,
 * sample counts and dates (unavailable answers apart, never as zero), the query set versions, the budget approvals paid
 * queries need, each paid run's coverage, manual observations waiting for review and the latest observations.
 */
type Overview = Awaited<ReturnType<typeof geoOverview>>;

const TYPE: Record<string, string> = { linked_citation: "linked citation", unlinked_mention: "unlinked mention", absent: "absent", unavailable: "unavailable" };
const label = (p: string) => AI_PROVIDER_LABEL[p as AiProvider] ?? p;
const usd = (v: unknown) => `$${Number(v ?? 0).toFixed(4)}`;
const day = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 10) : "—");

function Row({ g }: { g: VisibilityGroup }) {
  return (
    <tr>
      <td className="px-2 py-1 font-medium text-fg">{g.key === "all" ? "All assistants" : label(g.key)}</td>
      <td className="px-2 py-1 tabular-nums">{g.linked}</td>
      <td className="px-2 py-1 tabular-nums">{g.unlinked}</td>
      <td className="px-2 py-1 tabular-nums">{g.absent}{g.noAnswer ? <span className="text-xs text-fg-subtle"> ({g.noAnswer} no AI answer shown)</span> : null}</td>
      <td className="px-2 py-1 tabular-nums">{g.unavailable}</td>
      <td className="px-2 py-1">{describeRate(g.citationRate)}</td>
      <td className="px-2 py-1">{describeRate(g.presenceRate)}</td>
      <td className="px-2 py-1 tabular-nums text-xs">{g.firstObserved ?? "—"} – {g.lastObserved ?? "—"}</td>
    </tr>
  );
}

export function AiGeoSection({ data }: { data: Overview }) {
  const { report, sets, active, approvals, runs, pending, recent, settings } = data;
  const live = approvals.find((a) => a.status === "approved" && active && a.query_set_id === active.set.id && new Date(a.valid_until) > new Date() && a.spent_usd < a.max_usd);
  const providers = AI_PROVIDERS.map((id) => ({ id, label: AI_PROVIDER_LABEL[id], unitUsd: data.unitCosts[id]?.usd ?? null }));
  return (
    <details className="group mb-6 rounded-lg border border-line p-4" open>
      <summary className="cursor-pointer list-none font-semibold text-fg [&::-webkit-details-marker]:hidden">
        Measured visibility{" "}
        <span className="font-normal text-fg-subtle">
          · {active ? `query set version ${active.set.version}` : "no reviewed query set"} · {live ? `budget ${usd(live.spent_usd)} of $${live.max_usd.toFixed(2)} spent` : "no approved budget: paid queries are refused"}
        </span>
      </summary>
      <div className="mt-3 space-y-4 text-sm">
        <p className="text-fg-muted">
          Recomputed from dated observations ({report.from} to {report.to}): a linked citation is a source the assistant returned on this site (canonical URL, redirects and duplicates merged); an unlinked mention names the site
          without linking it; absent means it answered without either. Unavailable answers (outages, timeouts) are listed apart and left out of every rate. Manual observations count once reviewed. These are samples of
          API answers and reviewed checks, not what every reader sees, and no rate here predicts a citation.
        </p>
        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full min-w-[44rem] text-sm">
            <thead className="bg-surface-muted text-left text-xs text-fg-subtle">
              <tr>
                <th scope="col" className="px-2 py-1">Assistant</th>
                <th scope="col" className="px-2 py-1">Linked</th>
                <th scope="col" className="px-2 py-1">Unlinked</th>
                <th scope="col" className="px-2 py-1">Absent</th>
                <th scope="col" className="px-2 py-1">Unavailable (not counted)</th>
                <th scope="col" className="px-2 py-1">Cited</th>
                <th scope="col" className="px-2 py-1">Cited or named</th>
                <th scope="col" className="px-2 py-1">Dates</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              <Row g={report.overall} />
              {report.byProvider.map((g) => <Row key={g.key} g={g} />)}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-fg-subtle">
          Coverage: {report.coverage.runs} paid run(s) planned {report.coverage.planned} answer(s), collected {report.coverage.collected} ({report.coverage.unavailable} unavailable), {report.coverage.missing} not collected.
          {report.excluded.pendingReview ? ` ${report.excluded.pendingReview} manual observation(s) wait for review and are not counted.` : ""} Query set version(s): {report.queryVersions.join(", ") || "—"}. Method: {report.method}.
        </p>

        <AiGeoControls activeSetId={active?.set.id ?? null} items={(active?.items ?? []).map((i) => ({ id: i.id, query: i.query }))} providers={providers} settings={settings} />

        <div>
          <p className="mb-1 font-medium text-fg">Query set versions</p>
          {sets.length ? (
            <ul className="divide-y divide-line">
              {sets.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <span>
                    <Badge t={s.status === "active" ? "green" : s.status === "draft" ? "amber" : "gray"}>{s.status}</Badge> v{s.version} · {s.label} · {s.items} quer(ies)
                    <span className="text-xs text-fg-subtle"> · {s.reviewed_by ? `approved by ${s.reviewed_by} on ${day(s.reviewed_at)}` : "not reviewed"}{s.restored_from ? ` · restored over v${s.restored_from}` : ""}</span>
                    {s.status === "draft" && data.draftItems[s.id]?.length ? (
                      <span className="mt-1 block text-xs text-fg-muted">{data.draftItems[s.id]!.slice(0, 8).map((i) => `${i.query} (${i.intent.replace("_", " ")}, ${i.locale}, ${i.market}${i.target_path ? `, ${i.target_path}` : ""})`).join(" · ")}</span>
                    ) : null}
                  </span>
                  <span className="flex gap-1">
                    {s.status === "draft" && <ApiButton url="/api/admin/seo/ai-visibility/geo" body={{ action: "set_activate", id: s.id }} label="Approve and activate" confirm={`Make version ${s.version} the active query set? Paid queries of it still need a budget approval.`} />}
                    {s.status === "draft" && <ApiButton url="/api/admin/seo/ai-visibility/geo" body={{ action: "set_discard", id: s.id }} label="Discard draft" variant="ghost" />}
                    {s.status === "retired" && <ApiButton url="/api/admin/seo/ai-visibility/geo" body={{ action: "set_activate", id: s.id }} label="Restore" variant="ghost" confirm={`Restore version ${s.version} as the active query set? The current version is kept as retired.`} />}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-fg-subtle">No query set yet. Start one from the current prompts, then review its intents, markets and target pages.</p>
          )}
        </div>

        <div>
          <p className="mb-1 font-medium text-fg">Budget approvals for paid queries</p>
          {approvals.length ? (
            <ul className="divide-y divide-line">
              {approvals.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <span>
                    <Badge t={a.status === "approved" ? "green" : a.status === "pending" ? "amber" : "gray"}>{a.status}</Badge> v{a.query_version} · {a.providers.map(label).join(", ")} · {a.runs} run(s) · estimate {usd(a.estimate_usd)} · cap ${a.max_usd.toFixed(2)} · spent {usd(a.spent_usd)} · until {day(a.valid_until)}
                    <span className="text-xs text-fg-subtle"> · {Object.entries(a.unit_costs).map(([p, u]) => `${label(p)} ${u.usd === null ? "?" : usd(u.usd)}/answer (${u.basis})`).join(", ")} · requested by {a.requested_by ?? "—"}{a.decided_by ? `, ${a.status} by ${a.decided_by}` : ""}</span>
                  </span>
                  <span className="flex gap-1">
                    {a.status === "pending" && <ApiButton url="/api/admin/seo/ai-visibility/geo" body={{ action: "budget_decide", id: a.id, decision: "approve" }} label="Approve budget" confirm={`Approve up to $${a.max_usd.toFixed(2)} of paid queries (estimate ${usd(a.estimate_usd)}) until ${day(a.valid_until)}?`} />}
                    {a.status === "pending" && <ApiButton url="/api/admin/seo/ai-visibility/geo" body={{ action: "budget_decide", id: a.id, decision: "reject" }} label="Reject" variant="ghost" />}
                    {a.status === "approved" && <ApiButton url="/api/admin/seo/ai-visibility/geo" body={{ action: "budget_decide", id: a.id, decision: "revoke" }} label="Revoke" variant="ghost" confirm="Revoke this budget? Paid queries stop until a new one is approved." />}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-fg-subtle">No budget requested. Without an approved budget the weekly run asks nothing.</p>
          )}
        </div>

        {runs.length > 0 && (
          <div>
            <p className="mb-1 font-medium text-fg">Paid runs</p>
            <ul className="space-y-0.5 text-xs tabular-nums">
              {runs.map((r) => (
                <li key={String(r.id)}>
                  {String(r.run_on)} · v{String(r.query_version ?? "—")} · {String(r.status)} · planned {String(r.planned)}, collected {String(r.collected)}, unavailable {String(r.unavailable)} · estimate {usd(r.estimate_usd)}, spent {usd(r.spent_usd)}
                  {r.note ? ` · ${String(r.note)}` : ""}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <p className="mb-1 font-medium text-fg">Manual observations waiting for review ({pending.length})</p>
          {pending.length ? (
            <ul className="divide-y divide-line">
              {pending.map((o) => (
                <li key={String(o.id)} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <span>
                    {String(o.observed_on)} · {label(String(o.provider))}{o.model ? ` (${String(o.model)})` : ""} · “{String(o.query)}” · {TYPE[String(o.mention_type)]}
                    {(o.canonical_cited_urls as string[]).length ? ` · ${(o.canonical_cited_urls as string[]).join(", ")}` : ""}
                    <span className="block text-xs text-fg-subtle">{String(o.evidence ?? "")} · entered by {String(o.entered_by ?? "—")}</span>
                  </span>
                  <span className="flex gap-1">
                    <ApiButton url="/api/admin/seo/ai-visibility/geo" body={{ action: "observation_review", id: o.id, decision: "accept" }} label="Accept" />
                    <ApiButton url="/api/admin/seo/ai-visibility/geo" body={{ action: "observation_review", id: o.id, decision: "reject" }} label="Reject" variant="ghost" />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-fg-subtle">None.</p>
          )}
        </div>

        {recent.length > 0 && (
          <div>
            <p className="mb-1 font-medium text-fg">Latest observations</p>
            <ul className="space-y-0.5 text-xs">
              {recent.map((o) => (
                <li key={String(o.id)}>
                  {String(o.observed_on)} · {String(o.method)} · {label(String(o.provider))} · v{String(o.query_version ?? "—")} · “{String(o.query)}” · {TYPE[String(o.mention_type)]}
                  {(o.canonical_cited_urls as string[]).length ? ` · ${(o.canonical_cited_urls as string[]).join(", ")}` : ""}
                  {(o.rejected_citations as unknown[]).length ? ` · ${(o.rejected_citations as unknown[]).length} citation(s) rejected (not among the returned sources)` : ""}
                  {o.unavailable_reason ? ` · ${String(o.unavailable_reason)}` : ""}
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="text-xs text-fg-subtle">
          Suggestions ({data.recommendations.pending} waiting, {data.recommendations.decided} decided) are in Recommendations under AI answer clarity. They are never drafted or published automatically.
        </p>
      </div>
    </details>
  );
}
