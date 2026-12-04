"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/admin/ui";
import { Alert, Button, Field, Input, Select } from "@/components/ui/form";

type Settings = { enabled: boolean; research: boolean; demand: { minImpressions: number | null; minSearchVolume: number | null; whenNoData: "pass" | "reject" } };

const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

/**
 * Settings → Editorial calendar → Topic validation (D-161): the quality gate between topic selection and the calendar.
 * A topic an existing article already ranks for becomes a Content audit suggestion on that article (two or more
 * competing articles: Technical SEO) instead of a calendar entry; one below the owner's demand minimum is rejected.
 */
export function TopicValidationCard({ initial }: { initial: Settings }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [research, setResearch] = useState(initial.research);
  const [minImpressions, setMinImpressions] = useState(initial.demand.minImpressions?.toString() ?? "");
  const [minVolume, setMinVolume] = useState(initial.demand.minSearchVolume?.toString() ?? "");
  const [whenNoData, setWhenNoData] = useState(initial.demand.whenNoData);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const body: Settings = { enabled, research, demand: { minImpressions: numOrNull(minImpressions), minSearchVolume: numOrNull(minVolume), whenNoData } };
      const res = await fetch("/api/admin/editorial/validation", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `Request failed (${res.status})`, issues: data.issues });
      else {
        setMsg({ ok: true, text: "Saved. The next selection run uses it." });
        router.refresh();
      }
    } catch {
      setMsg({ ok: false, text: "Could not reach the server." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-6">
      <Card>
        <fieldset className="space-y-4">
          <legend className="text-base font-semibold text-fg">Before a topic is planned</legend>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <span>
              <span className="block font-medium text-fg">Validate topics before they reach the calendar</span>
              <span className="block text-fg-muted">
                Each topic your rules would select (and each one you Select) is checked first. If one of your articles already ranks in the top 20 for its query in Search Console, the topic is not planned: it becomes a suggestion on that article in <strong>Content audit</strong> (answer the query there instead). If two or more of your articles rank for it, they already compete: the suggestion goes to <strong>Technical SEO</strong>. A topic below your demand minimum is rejected. Time-sensitive news is only checked for repeats. Every decision and its reason shows on Editorial calendar → Topics, where <strong>Add anyway</strong> skips the checks for one topic. Off: topics are planned as before.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={research} disabled={!enabled} onChange={(e) => setResearch(e.target.checked)} />
            <span>
              <span className="block font-medium text-fg">Research each topic before it is planned</span>
              <span className="block text-fg-muted">
                The topics that pass the checks above go to the <strong>Topic validation crew</strong> (flow Topic validation), one at a time. It checks that what the topic names is real and described correctly (official documentation, and your own repositories for claims about your systems), and whether a new article is needed or an existing one should answer it. Only topics it finds valid are planned and added to the calendar; one an existing article should answer becomes a suggestion in Content audit; one with a false premise, or with fewer sources than Research checks asks for, is rejected. A review that does not finish holds the topic for the next run: it is never let through. Costs one crew run per topic. Topics also get a <strong>Check</strong> button.
              </span>
            </span>
          </label>
        </fieldset>
      </Card>
      <Card>
        <fieldset className="space-y-4">
          <legend className="text-base font-semibold text-fg">Demand</legend>
          <p className="text-sm text-fg-muted">A topic passes when it meets either minimum you set. Search Console impressions are your site&apos;s, for the topic&apos;s queries, over the last 28 synced days; search volume comes from the keyword lookups (Topic ranking → Look up search volume).</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Minimum Search Console impressions (28 days)" htmlFor="min-impressions" optional hint="Empty: not checked.">
              <Input id="min-impressions" type="number" inputMode="numeric" min={1} value={minImpressions} onChange={(e) => setMinImpressions(e.target.value)} />
            </Field>
            <Field label="Minimum monthly search volume" htmlFor="min-volume" optional hint="Empty: not checked.">
              <Input id="min-volume" type="number" inputMode="numeric" min={1} value={minVolume} onChange={(e) => setMinVolume(e.target.value)} />
            </Field>
            <Field label="When a topic has no demand data" htmlFor="no-data" hint="Used only when a minimum is set: no impressions and no search volume.">
              <Select id="no-data" value={whenNoData} onChange={(e) => setWhenNoData(e.target.value as "pass" | "reject")}>
                <option value="pass">Let it through</option>
                <option value="reject">Reject it</option>
              </Select>
            </Field>
          </div>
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
        {busy ? "Saving…" : "Save topic validation"}
      </Button>
    </form>
  );
}
