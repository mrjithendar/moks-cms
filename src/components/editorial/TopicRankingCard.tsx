"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/admin/ui";
import { ApiButton } from "@/components/seo/ApiButton";
import { Alert, Button, Field, Input } from "@/components/ui/form";
import { FACTOR_INFO, FACTORS, INTENT_OPTIONS, type Factor, type RankingSettings } from "@/lib/editorial/ranking-policy";

export type RankedRow = { id: string; title: string; status: string; score: number | null; method: string | null; explanation: string | null; timeSensitive: boolean; sourceKinds: string[]; calendarId: string | null };

const SOURCE_LABEL: Record<string, string> = { x_trend: "X trend", x_search: "X search", news: "News", gsc_gap: "Search Console gap", content_idea: "Content idea" };
const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

/**
 * Settings → Editorial calendar → Topic ranking (D-151). Every weight starts empty (that factor is not used); with no
 * minimum score nothing is selected automatically and a person selects topics from the list. Select sends the topic
 * to the Editorial planning crew and onto the calendar; Reject keeps it out (with a reason).
 */
export function TopicRankingCard({ initial, categories, model, ranked }: { initial: RankingSettings; categories: { slug: string; label: string }[]; model: { version: number; metrics: Record<string, number>; nSamples: number } | null; ranked: RankedRow[] }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [weights, setWeights] = useState<Record<Factor, string>>(Object.fromEntries(FACTORS.map((f) => [f, initial.weights[f]?.toString() ?? ""])) as Record<Factor, string>);
  const [priorities, setPriorities] = useState<Record<string, string>>(Object.fromEntries(Object.entries(initial.categories.priorities).map(([k, v]) => [k, String(v)])));
  const [minScore, setMinScore] = useState(initial.selection.minScore === null ? "" : String(Math.round(initial.selection.minScore * 100)));
  const [maxPerRun, setMaxPerRun] = useState(initial.selection.maxPerRun?.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const body: RankingSettings = {
      ...s,
      weights: Object.fromEntries(FACTORS.map((f) => [f, numOrNull(weights[f])])) as RankingSettings["weights"],
      categories: { ...s.categories, priorities: Object.fromEntries(Object.entries(priorities).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, Number(v)])) },
      selection: { ...s.selection, minScore: minScore.trim() === "" ? null : Number(minScore) / 100, maxPerRun: numOrNull(maxPerRun) },
    };
    try {
      const res = await fetch("/api/admin/editorial/ranking/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `Request failed (${res.status})`, issues: data.issues });
      else {
        setMsg({ ok: true, text: "Saved. Press Score now to see the ranking with these weights." });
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
          <fieldset className="space-y-3">
            <legend className="text-base font-semibold text-fg">Weights</legend>
            <p className="text-sm text-fg-muted">How much each factor counts (0–100). Empty: the factor is not used. A topic without data for a factor is scored on the others, never as a zero.</p>
            <div className="grid gap-4 sm:grid-cols-2">
              {FACTORS.map((f) => (
                <Field key={f} label={FACTOR_INFO[f].label} htmlFor={`w-${f}`} optional hint={FACTOR_INFO[f].help}>
                  <Input id={`w-${f}`} type="number" inputMode="numeric" min={0} max={100} value={weights[f]} onChange={(e) => setWeights((p) => ({ ...p, [f]: e.target.value }))} />
                </Field>
              ))}
            </div>
          </fieldset>
        </Card>

        <Card>
          <fieldset className="space-y-3">
            <legend className="text-base font-semibold text-fg">Intents and categories</legend>
            <p className="text-sm text-fg-muted">Intents that count for &ldquo;Search intent fits&rdquo; (none: the factor is not used).</p>
            <div className="flex flex-wrap gap-3">
              {INTENT_OPTIONS.map((i) => (
                <label key={i} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={s.intents.includes(i)} onChange={() => setS({ ...s, intents: toggle(s.intents, i) })} />
                  {i}
                </label>
              ))}
            </div>
            <p className="pt-2 text-sm text-fg-muted">Per category: allow it (none ticked: any category) and its priority (0–100, for &ldquo;Category priority&rdquo;; empty: none).</p>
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
            <legend className="text-base font-semibold text-fg">Selection</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Minimum score (%)" htmlFor="min-score" optional hint="Topics at or above it are selected, planned and put on the calendar. Empty: nothing is selected automatically.">
                <Input id="min-score" type="number" min={0} max={100} value={minScore} onChange={(e) => setMinScore(e.target.value)} />
              </Field>
              <Field label="At most per run" htmlFor="max-run" optional hint="Empty: no cap.">
                <Input id="max-run" type="number" min={1} max={100} value={maxPerRun} onChange={(e) => setMaxPerRun(e.target.value)} />
              </Field>
            </div>
            {[
              ["afterDiscovery", "Run selection after every discovery run", "Score, select, plan and add to the calendar as soon as discovery has stored its topics."],
              ["useModel", "Score with the trained topic model", model ? `Model v${model.version}, trained on ${model.nSamples} published calendar articles${typeof model.metrics.auc_model === "number" && typeof model.metrics.auc_weights === "number" ? ` (held-out AUC ${model.metrics.auc_model.toFixed(3)} against ${model.metrics.auc_weights.toFixed(3)} for the weights)` : ""}. Editorial calendar → Results shows how it was evaluated.` : "No model has passed its evaluation yet: the weights score topics."],
              ["lookupKeywords", "Look up search volume and difficulty for topics", "Adds open topics' keywords to DataForSEO's keyword job (its monthly budget and per-run limit apply)."],
              ["spreadCategories", "Spread categories", "A proposed publication time avoids a day that already has a topic of the same category, when another day fits."],
            ].map(([key, label, help]) => {
              const k = key as "afterDiscovery" | "useModel" | "lookupKeywords" | "spreadCategories";
              const checked = k === "afterDiscovery" ? s.selection.afterDiscovery : s[k];
              return (
                <label key={k} className="flex items-start gap-3 text-sm">
                  <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setS(k === "afterDiscovery" ? { ...s, selection: { ...s.selection, afterDiscovery: e.target.checked } } : { ...s, [k]: e.target.checked })} />
                  <span>
                    <span className="block font-medium text-fg">{label}</span>
                    <span className="block text-fg-muted">{help}</span>
                  </span>
                </label>
              );
            })}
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
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save topic ranking"}
        </Button>
      </form>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-semibold text-fg">Topics</h3>
          <div className="flex flex-wrap gap-2">
            <ApiButton url="/api/admin/editorial/ranking/score" label="Score now" />
            <ApiButton url="/api/admin/editorial/selection/run" label="Run selection" confirm="Select by your rules, have the planning crew plan each topic and add them to the calendar?" followHref />
          </div>
        </div>
        {ranked.length === 0 ? (
          <p className="mt-2 text-sm text-fg-muted">No topics yet: run Topic discovery first.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {ranked.map((t) => (
              <li key={t.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-medium text-fg [overflow-wrap:anywhere]">
                    {t.title}
                    {t.timeSensitive && <span className="ml-2 rounded-full bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-800 dark:bg-sky-500/10 dark:text-sky-200">news</span>}
                  </p>
                  <p className="text-xs text-fg-subtle">
                    {t.score === null ? "not scored" : `${Math.round(t.score * 100)}%`} · {t.status} · {t.sourceKinds.map((k) => SOURCE_LABEL[k] ?? k).join(", ")}
                    {t.calendarId && (
                      <>
                        {" · "}
                        <Link className="underline" href={`/admin/calendar?phase=all#item-${t.calendarId}`}>
                          on the calendar
                        </Link>
                      </>
                    )}
                  </p>
                  {t.explanation && <p className="text-sm text-fg-muted">{t.explanation}</p>}
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  {["discovered", "selected"].includes(t.status) && (
                    <>
                      <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "select" }} label="Select" confirm="Plan this topic and add it to the editorial calendar?" />
                      <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "reject" }} label="Reject" variant="ghost" />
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
