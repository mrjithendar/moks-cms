"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/admin/ui";
import { ApiButton } from "@/components/seo/ApiButton";
import { SaveBar } from "@/components/admin/SaveBar";
import { Alert, Field, Input } from "@/components/ui/form";
import { TopicDecision } from "@/components/editorial/TopicRowActions";
import { capacitySettingsOf } from "@/lib/editorial/capacity-policy";
import { ALL_VALID_TOPICS, DEFAULT_OPPORTUNITY_WEIGHTS, OPPORTUNITY_FACTOR_INFO, OPPORTUNITY_FACTORS, opportunityWeightsOf, TOPIC_FACTOR_INFO, TOPIC_FACTORS, TOPIC_WEIGHTS, type OpportunityFactor, type RankingSettings } from "@/lib/editorial/ranking-policy";

export type RankedRow = { id: string; title: string; status: string; validationStatus: string; score: number | null; method: string | null; explanation: string | null; timeSensitive: boolean; sourceKinds: string[]; calendarId: string | null };

const SOURCE_LABEL: Record<string, string> = { x_trend: "X trend", x_search: "X search", news: "News", gsc_gap: "Search Console gap", content_idea: "Content idea", dataforseo: "DataForSEO keyword" };
const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

/**
 * Editorial → Editorial Settings → Discovery → Ranking and Scheduling → Topic ranking (D-151, D-178). schedule_topic_flow ranks valid topics with fixed
 * weights (shown, not editable); the owner sets which categories may be scheduled and their priority (the editorial
 * priority factor), a lower cap than five per run or all valid topics (D-189), spreading categories, and keyword
 * lookups. Schedule gives one valid
 * topic a calendar date now; Reject keeps it out.
 */
export function TopicRankingCard({ initial, categories, model, ranked }: { initial: RankingSettings; categories: { slug: string; label: string }[]; model: { version: number; metrics: Record<string, number>; nSamples: number } | null; ranked: RankedRow[] }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [priorities, setPriorities] = useState<Record<string, string>>(Object.fromEntries(Object.entries(initial.categories.priorities).map(([k, v]) => [k, String(v)])));
  const [maxPerRun, setMaxPerRun] = useState(typeof initial.selection.maxPerRun === "number" ? String(initial.selection.maxPerRun) : "");
  const [allValid, setAllValid] = useState(initial.selection.maxPerRun === ALL_VALID_TOPICS);
  // KAN-166 (D-387): capacity limits; empty means no limit.
  const cap0 = capacitySettingsOf(initial);
  const [maxOpenDrafts, setMaxOpenDrafts] = useState(cap0.maxOpenDrafts === null ? "" : String(cap0.maxOpenDrafts));
  const [maxRunningDrafts, setMaxRunningDrafts] = useState(cap0.maxRunningDrafts === null ? "" : String(cap0.maxRunningDrafts));
  const [reservePercent, setReservePercent] = useState(String(cap0.budgetReservePercent));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);
  // D-343: the opportunity score's weights, whole percentages adding up to 100.
  const [weights, setWeights] = useState<Record<OpportunityFactor, string>>(Object.fromEntries(OPPORTUNITY_FACTORS.map((f) => [f, String(opportunityWeightsOf(initial)[f])])) as Record<OpportunityFactor, string>);
  const weightTotal = OPPORTUNITY_FACTORS.reduce((n, f) => n + (Number(weights[f]) || 0), 0);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const body: RankingSettings = {
      ...s,
      categories: { ...s.categories, priorities: Object.fromEntries(Object.entries(priorities).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, Number(v)])) },
      selection: { maxPerRun: allValid ? ALL_VALID_TOPICS : numOrNull(maxPerRun) },
      capacity: { maxOpenDrafts: numOrNull(maxOpenDrafts), maxRunningDrafts: numOrNull(maxRunningDrafts), budgetReservePercent: reservePercent.trim() === "" ? 0 : Number(reservePercent) },
      opportunityWeights: Object.fromEntries(OPPORTUNITY_FACTORS.map((f) => [f, Number(weights[f]) || 0])) as Record<OpportunityFactor, number>,
    };
    try {
      const res = await fetch("/api/admin/editorial/ranking/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `Request failed (${res.status})`, issues: data.issues });
      else {
        setMsg({ ok: true, text: "Saved. The next scheduling run uses it." });
        router.refresh();
      }
    } catch {
      setMsg({ ok: false, text: "Could not reach the server." });
    } finally {
      setBusy(false);
    }
  }

  const toggle = <T extends string>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <div className="space-y-6">
      <form onSubmit={save} className="space-y-6">
        <Card>
          <h3 className="text-base font-semibold text-fg">How topics are ranked</h3>
          <p className="mt-1 text-sm text-fg-muted">
            The flow Schedule topics ranks every valid topic with these fixed weights, then lowers the score of a topic that repeats a calendar entry, a recent article or a better-ranked topic. The best ones (at most five a run, or all of them when you choose so below) get calendar dates under your publishing settings; the rest stay valid for the next run. Each topic&apos;s factors and the reason for its rank show in each row&apos;s details on Editorial → Calendar.
          </p>
          <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
            {TOPIC_FACTORS.map((f) => (
              <div key={f}>
                <dt className="font-medium text-fg">
                  {TOPIC_FACTOR_INFO[f].label}: {Math.round(TOPIC_WEIGHTS[f] * 100)}&nbsp;%
                </dt>
                <dd className="text-fg-muted">{TOPIC_FACTOR_INFO[f].help}</dd>
              </div>
            ))}
          </dl>
          {model && (
            <p className="mt-3 text-xs text-fg-subtle">
              Topic model v{model.version}, trained on {model.nSamples} published calendar articles
              {typeof model.metrics.auc_model === "number" && typeof model.metrics.auc_weights === "number" ? ` (held-out AUC ${model.metrics.auc_model.toFixed(3)} against ${model.metrics.auc_weights.toFixed(3)} for the weights)` : ""}: reported under Editorial → Calendar → Results, not used to rank.
            </p>
          )}
        </Card>

        <Card>
          <fieldset className="space-y-3">
            <legend className="text-base font-semibold text-fg">Opportunity score</legend>
            <p className="text-sm text-fg-muted">
              Validation scores every topic on these factors and keeps the breakdown in its details. The score is the weighted mean of the factors that have data: a factor without data (an emerging topic has no search history yet) is left out and its weight not counted, so it is never scored as 0. Changing a weight re-scores every topic at once. Whole percentages that add up to 100.
            </p>
            <ul className="divide-y divide-line">
              {OPPORTUNITY_FACTORS.map((f) => (
                <li key={f} className="flex flex-wrap items-start justify-between gap-3 py-2 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-fg">{OPPORTUNITY_FACTOR_INFO[f].label}</span>
                    <span className="block text-fg-muted">{OPPORTUNITY_FACTOR_INFO[f].help}</span>
                  </span>
                  <Input aria-label={`${OPPORTUNITY_FACTOR_INFO[f].label} weight`} className="w-24" type="number" min={0} max={100} step={1} value={weights[f]} onChange={(e) => setWeights((w) => ({ ...w, [f]: e.target.value }))} />
                </li>
              ))}
            </ul>
            <p className={`text-sm ${weightTotal === 100 ? "text-fg-muted" : "text-danger-strong"}`} role={weightTotal === 100 ? undefined : "alert"}>
              Total {weightTotal}%{weightTotal === 100 ? "." : ": the weights must add up to 100."}{" "}
              <button type="button" className="underline" onClick={() => setWeights(Object.fromEntries(OPPORTUNITY_FACTORS.map((f) => [f, String(DEFAULT_OPPORTUNITY_WEIGHTS[f])])) as Record<OpportunityFactor, string>)}>
                Use the defaults
              </button>
            </p>
          </fieldset>
        </Card>

        <Card>
          <fieldset className="space-y-3">
            <legend className="text-base font-semibold text-fg">Categories</legend>
            <p className="text-sm text-fg-muted">Per category: allow it (none ticked: any category) and its priority (0–100, the editorial priority factor; empty: none).</p>
            <ul className="divide-y divide-line">
              {categories.map((c) => (
                <li key={c.slug} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={s.categories.allowed.includes(c.slug)} onChange={() => setS({ ...s, categories: { ...s.categories, allowed: toggle(s.categories.allowed, c.slug) } })} />
                    {c.label}
                  </label>
                  <Input aria-label={`${c.label} priority`} className="w-24" type="number" min={0} max={100} value={priorities[c.slug] ?? ""} onChange={(e) => setPriorities((p) => ({ ...p, [c.slug]: e.target.value }))} />
                </li>
              ))}
            </ul>
          </fieldset>
        </Card>

        <Card>
          <fieldset className="space-y-4">
            <legend className="text-base font-semibold text-fg">Scheduling</legend>
            <Field label="At most per run" htmlFor="max-run" optional hint="Never more than five. Empty: five.">
              <Input id="max-run" type="number" min={1} max={5} value={maxPerRun} disabled={allValid} onChange={(e) => setMaxPerRun(e.target.value)} />
            </Field>
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1" checked={allValid} onChange={(e) => setAllValid(e.target.checked)} />
              <span>
                <span className="block font-medium text-fg">All valid topics</span>
                <span className="block text-fg-muted">
                  No per-run cap: every valid topic in an allowed category is scheduled, best first. Your publishing settings still apply (publishing times, per day, per week, minimum gap, preparation lead), so “all” means all that fit a slot in the next 90 days; the rest stay valid for a later run. Each scheduled topic is researched and drafted straight away (or at its preparation time).
                </span>
              </span>
            </label>
            <Field label="At most open drafts" htmlFor="max-open-drafts" optional hint="Topics waiting to be written, being researched or written, or waiting for review. When this many are open, scheduling waits. Empty: no limit.">
              <Input id="max-open-drafts" type="number" min={1} max={500} value={maxOpenDrafts} onChange={(e) => setMaxOpenDrafts(e.target.value)} />
            </Field>
            <Field label="At most drafting runs at once" htmlFor="max-running-drafts" optional hint="Research, writing and image runs queued or running. When this many run, scheduling waits. Empty: no limit.">
              <Input id="max-running-drafts" type="number" min={1} max={100} value={maxRunningDrafts} onChange={(e) => setMaxRunningDrafts(e.target.value)} />
            </Field>
            <Field label="Budget reserve (%)" htmlFor="budget-reserve" optional hint="Share of the LiteLLM budget kept back. Scheduling stops when the money left is at or below it, and otherwise schedules only as many topics as the rest pays for at the recent cost per article. Empty: 0.">
              <Input id="budget-reserve" type="number" min={0} max={90} value={reservePercent} onChange={(e) => setReservePercent(e.target.value)} />
            </Field>
            {(
              [
                ["lookupKeywords", "Look up search volume and difficulty for topics", "Adds open topics' keywords to DataForSEO's keyword job (its monthly budget and per-run limit apply), so SEO opportunity has data."],
                ["spreadCategories", "Spread categories", "A publication slot avoids a day that already has a topic of the same category, when another day fits."],
              ] as const
            ).map(([k, label, help]) => (
              <label key={k} className="flex items-start gap-3 text-sm">
                <input type="checkbox" className="mt-1" checked={s[k]} onChange={(e) => setS({ ...s, [k]: e.target.checked })} />
                <span>
                  <span className="block font-medium text-fg">{label}</span>
                  <span className="block text-fg-muted">{help}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </Card>

        {msg && (
          <Alert tone={msg.ok ? "success" : "error"}>
            {msg.text}
            {msg.issues?.length ? (
              <ul className="mt-1 list-disc pl-5">
                {msg.issues.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            ) : null}
          </Alert>
        )}
        <SaveBar label={busy ? "Saving…" : "Save topic ranking"} what="topic ranking" busy={busy} />
      </form>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-semibold text-fg">Topics</h3>
          <div className="flex flex-wrap gap-2">
            <ApiButton url="/api/admin/editorial/selection/run" label="Run scheduling" confirm="Rank the valid topics and give the best (as many as Topic ranking → At most per run allows) calendar dates now?" followHref />
          </div>
        </div>
        {ranked.length === 0 ? (
          <p className="mt-2 text-sm text-fg-muted">No valid topic yet: discovery finds topics, validation decides which are valid.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {ranked.map((t) => (
              <li key={t.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-medium text-fg [overflow-wrap:anywhere]">
                    {t.title}
                    {t.timeSensitive && <span className="ml-2 rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info-strong">news</span>}
                  </p>
                  <p className="text-xs text-fg-subtle">
                    {t.score === null ? "not ranked yet" : `${Math.round(t.score * 100)}%`} · {t.status === "new" ? t.validationStatus : t.status} · {t.sourceKinds.map((k) => SOURCE_LABEL[k] ?? k).join(", ")}
                    {t.calendarId && (
                      <>
                        {" · "}
                        <Link className="underline" href={`/admin/calendar?open=c:${t.calendarId}`}>
                          on the calendar
                        </Link>
                      </>
                    )}
                  </p>
                  {t.explanation && <p className="text-sm text-fg-muted">{t.explanation}</p>}
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  {t.status === "new" && t.validationStatus === "valid" && (
                    <>
                      <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "schedule" }} label="Schedule" confirm="Rank this topic and give it a calendar date now?" followHref />
                      <TopicDecision id={t.id} action="reject" />
                    </>
                  )}
                  {t.status === "rejected" && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "restore" }} label="Restore" variant="ghost" />}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
