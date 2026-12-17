"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Button, Field, Input, Select, Textarea } from "@/components/ui/form";

/**
 * AI visibility → Measured visibility (KAN-223, D-428): the forms that change something. Each posts to
 * /api/admin/seo/ai-visibility/geo (admins only, same origin, audit-logged) and the page is read again. None of them asks
 * an assistant, spends money, edits an article or publishes: a budget request waits for an admin's approval, a manual
 * observation for review, a suggestion for an editor in Recommendations.
 */
type Item = { id: string; query: string };
type Props = {
  activeSetId: string | null;
  items: Item[];
  providers: { id: string; label: string; unitUsd: number | null }[];
  settings: { ambiguousNames: { name: string; context: string[] }[]; windowDays: number; minSamples: number; maxSuggestions: number; recommendationsPaused: boolean; pausedBy: string | null };
};

const URL_LINES = (s: string) => s.split(/\s+/).map((x) => x.trim()).filter(Boolean);

export function AiGeoControls({ activeSetId, items, providers, settings }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState("");
  const [label, setLabel] = useState("");
  const [budget, setBudget] = useState({ providers: providers.filter((p) => p.unitUsd !== null).map((p) => p.id), runs: "4", validDays: "31", maxUsd: "", assumed: {} as Record<string, string>, note: "" });
  const [obs, setObs] = useState({ itemId: items[0]?.id ?? "", provider: providers[0]?.id ?? "claude", model: "", observedOn: "", mentionType: "absent", sources: "", citedUrls: "", answerExcerpt: "", unavailableReason: "", evidence: "" });
  const [geo, setGeo] = useState({ names: settings.ambiguousNames.map((a) => `${a.name} | ${a.context.join(", ")}`).join("\n"), windowDays: String(settings.windowDays), minSamples: String(settings.minSamples), maxSuggestions: String(settings.maxSuggestions) });

  async function send(what: string, body: unknown) {
    setBusy(what);
    setError("");
    setNote("");
    try {
      const res = await fetch("/api/admin/seo/ai-visibility/geo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const out = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[]; message?: string };
      if (!res.ok) setError([out.error ?? `The request failed (HTTP ${res.status}).`, ...(out.issues ?? [])].join(" "));
      else if (out.message) setNote(out.message);
      router.refresh();
    } catch {
      setError("The request did not reach the site.");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="sm" loading={busy === "from"} onClick={() => send("from", { action: "set_from_prompts" })}>
          New version from current prompts
        </Button>
        <Button type="button" variant="secondary" size="sm" loading={busy === "rec"} disabled={settings.recommendationsPaused} onClick={() => send("rec", { action: "recommend" })}>
          Suggest improvements
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
      {note && <Alert tone="success">{note}</Alert>}

      <details>
        <summary className="cursor-pointer font-medium text-accent-text">New query set version</summary>
        <form className="mt-2 grid gap-3" onSubmit={(e) => { e.preventDefault(); void send("set", { action: "set_create", label, lines }); }}>
          <Field label="Version name" htmlFor="geo-label">
            <Input id="geo-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} required />
          </Field>
          <Field label="Queries, one per line" htmlFor="geo-lines" hint="query | intent | locale | market | /target-page. Intents: informational, how_to, comparison, troubleshooting, navigational, commercial. Market: global or a two-letter country code.">
            <Textarea id="geo-lines" rows={6} value={lines} onChange={(e) => setLines(e.target.value)} required />
          </Field>
          <div><Button type="submit" variant="secondary" size="sm" loading={busy === "set"}>Save as draft</Button></div>
        </form>
      </details>

      {activeSetId && (
        <details>
          <summary className="cursor-pointer font-medium text-accent-text">Request a budget for paid queries</summary>
          <form
            className="mt-2 grid gap-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              const assumedUnitUsd = Object.fromEntries(Object.entries(budget.assumed).filter(([k, v]) => v && budget.providers.includes(k)).map(([k, v]) => [k, Number(v)]));
              void send("budget", { action: "budget_request", querySetId: activeSetId, providers: budget.providers, runs: Number(budget.runs), validDays: Number(budget.validDays), maxUsd: Number(budget.maxUsd), assumedUnitUsd, note: budget.note || null });
            }}
          >
            <fieldset className="sm:col-span-2">
              <legend className="mb-1 font-medium text-fg">Assistants to ask</legend>
              <div className="flex flex-wrap gap-3">
                {providers.map((p) => (
                  <label key={p.id} className="flex items-center gap-1">
                    <input type="checkbox" checked={budget.providers.includes(p.id)} onChange={(e) => setBudget((b) => ({ ...b, providers: e.target.checked ? [...b.providers, p.id] : b.providers.filter((x) => x !== p.id) }))} />
                    {p.label} <span className="text-xs text-fg-subtle">{p.unitUsd !== null ? `up to $${p.unitUsd.toFixed(4)} per answer billed` : "no billed answer yet"}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {providers.filter((p) => p.unitUsd === null && budget.providers.includes(p.id)).map((p) => (
              <Field key={p.id} label={`Assumed cost per answer, ${p.label} (USD)`} htmlFor={`geo-assume-${p.id}`} hint="No billed answer in the last 90 days: state the price you expect, from the provider's price list.">
                <Input id={`geo-assume-${p.id}`} type="number" step="0.0001" min={0} value={budget.assumed[p.id] ?? ""} onChange={(e) => setBudget((b) => ({ ...b, assumed: { ...b.assumed, [p.id]: e.target.value } }))} required />
              </Field>
            ))}
            <Field label="Runs covered" htmlFor="geo-runs"><Input id="geo-runs" type="number" min={1} max={52} value={budget.runs} onChange={(e) => setBudget((b) => ({ ...b, runs: e.target.value }))} /></Field>
            <Field label="Days valid" htmlFor="geo-days"><Input id="geo-days" type="number" min={1} max={92} value={budget.validDays} onChange={(e) => setBudget((b) => ({ ...b, validDays: e.target.value }))} /></Field>
            <Field label="Cap (USD)" htmlFor="geo-cap" hint="The most these runs may spend; a run stops before going over it."><Input id="geo-cap" type="number" step="0.01" min={0.01} value={budget.maxUsd} onChange={(e) => setBudget((b) => ({ ...b, maxUsd: e.target.value }))} required /></Field>
            <Field label="Reason" htmlFor="geo-budget-note"><Input id="geo-budget-note" value={budget.note} onChange={(e) => setBudget((b) => ({ ...b, note: e.target.value }))} maxLength={1000} /></Field>
            <div className="sm:col-span-2"><Button type="submit" variant="secondary" size="sm" loading={busy === "budget"}>Request budget</Button></div>
          </form>
        </details>
      )}

      {items.length > 0 && (
        <details>
          <summary className="cursor-pointer font-medium text-accent-text">Record a manual observation</summary>
          <form
            className="mt-2 grid gap-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send("obs", { action: "observation_add", itemId: obs.itemId, provider: obs.provider, model: obs.model || null, observedOn: obs.observedOn, mentionType: obs.mentionType, sources: URL_LINES(obs.sources), citedUrls: URL_LINES(obs.citedUrls), answerExcerpt: obs.answerExcerpt || null, unavailableReason: obs.unavailableReason || null, evidence: obs.evidence });
            }}
          >
            <Field label="Query" htmlFor="geo-obs-item"><Select id="geo-obs-item" value={obs.itemId} onChange={(e) => setObs((o) => ({ ...o, itemId: e.target.value }))}>{items.map((i) => <option key={i.id} value={i.id}>{i.query}</option>)}</Select></Field>
            <Field label="Assistant" htmlFor="geo-obs-provider"><Select id="geo-obs-provider" value={obs.provider} onChange={(e) => setObs((o) => ({ ...o, provider: e.target.value }))}>{providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</Select></Field>
            <Field label="Model shown" htmlFor="geo-obs-model"><Input id="geo-obs-model" value={obs.model} onChange={(e) => setObs((o) => ({ ...o, model: e.target.value }))} maxLength={120} /></Field>
            <Field label="Date observed" htmlFor="geo-obs-date"><Input id="geo-obs-date" type="date" value={obs.observedOn} onChange={(e) => setObs((o) => ({ ...o, observedOn: e.target.value }))} required /></Field>
            <Field label="Result" htmlFor="geo-obs-type">
              <Select id="geo-obs-type" value={obs.mentionType} onChange={(e) => setObs((o) => ({ ...o, mentionType: e.target.value }))}>
                <option value="linked_citation">Linked citation</option>
                <option value="unlinked_mention">Unlinked mention</option>
                <option value="absent">Absent</option>
                <option value="unavailable">Unavailable</option>
              </Select>
            </Field>
            <Field label="Sources shown" htmlFor="geo-obs-sources" hint="Every source URL the assistant showed, one per line."><Textarea id="geo-obs-sources" rows={3} value={obs.sources} onChange={(e) => setObs((o) => ({ ...o, sources: e.target.value }))} /></Field>
            <Field label="Site URLs cited" htmlFor="geo-obs-cited" hint="Only URLs that are among the sources shown."><Textarea id="geo-obs-cited" rows={2} value={obs.citedUrls} onChange={(e) => setObs((o) => ({ ...o, citedUrls: e.target.value }))} /></Field>
            <Field label="Answer excerpt" htmlFor="geo-obs-excerpt"><Textarea id="geo-obs-excerpt" rows={2} value={obs.answerExcerpt} onChange={(e) => setObs((o) => ({ ...o, answerExcerpt: e.target.value }))} /></Field>
            {obs.mentionType === "unavailable" && <Field label="Why unavailable" htmlFor="geo-obs-why"><Input id="geo-obs-why" value={obs.unavailableReason} onChange={(e) => setObs((o) => ({ ...o, unavailableReason: e.target.value }))} required /></Field>}
            <Field label="How it was observed" htmlFor="geo-obs-evidence" hint="Where, signed in or not, location, and where the screenshot is kept."><Textarea id="geo-obs-evidence" rows={2} value={obs.evidence} onChange={(e) => setObs((o) => ({ ...o, evidence: e.target.value }))} required /></Field>
            <div className="sm:col-span-2"><Button type="submit" variant="secondary" size="sm" loading={busy === "obs"}>Record for review</Button></div>
          </form>
        </details>
      )}

      <details>
        <summary className="cursor-pointer font-medium text-accent-text">Measurement settings</summary>
        <form
          className="mt-2 grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            const ambiguousNames = geo.names.split("\n").map((l) => l.split("|")).filter(([n]) => n?.trim()).map(([n, c = ""]) => ({ name: n!.trim(), context: c.split(",").map((x) => x.trim()).filter(Boolean) }));
            void send("geo", { action: "settings", patch: { ambiguousNames, windowDays: Number(geo.windowDays), minSamples: Number(geo.minSamples), maxSuggestions: Number(geo.maxSuggestions) } });
          }}
        >
          <Field label="Ambiguous names" htmlFor="geo-names" hint="name | context, context — a name that also belongs to others counts as a mention only with one of its context terms.">
            <Textarea id="geo-names" rows={3} value={geo.names} onChange={(e) => setGeo((g) => ({ ...g, names: e.target.value }))} />
          </Field>
          <Field label="Days of observations used" htmlFor="geo-window"><Input id="geo-window" type="number" min={7} max={365} value={geo.windowDays} onChange={(e) => setGeo((g) => ({ ...g, windowDays: e.target.value }))} /></Field>
          <Field label="Answered observations needed" htmlFor="geo-min"><Input id="geo-min" type="number" min={2} max={100} value={geo.minSamples} onChange={(e) => setGeo((g) => ({ ...g, minSamples: e.target.value }))} /></Field>
          <Field label="Suggestions per run at most" htmlFor="geo-max"><Input id="geo-max" type="number" min={1} max={200} value={geo.maxSuggestions} onChange={(e) => setGeo((g) => ({ ...g, maxSuggestions: e.target.value }))} /></Field>
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button type="submit" variant="secondary" size="sm" loading={busy === "geo"}>Save settings</Button>
            {settings.pausedBy !== "environment" && (
              <Button type="button" variant="secondary" size="sm" loading={busy === "pause"} onClick={() => send("pause", { action: "settings", patch: { recommendationsPaused: !settings.recommendationsPaused } })}>
                {settings.recommendationsPaused ? "Resume suggestions" : "Pause suggestions"}
              </Button>
            )}
          </div>
        </form>
      </details>
    </div>
  );
}
