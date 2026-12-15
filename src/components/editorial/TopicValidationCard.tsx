"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/admin/ui";
import { SaveBar } from "@/components/admin/SaveBar";
import { Alert, Field, Input, Select } from "@/components/ui/form";

type Settings = { enabled: boolean; demand: { minImpressions: number | null; minSearchVolume: number | null; whenNoData: "pass" | "reject" } };

const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

/**
 * Editorial → Editorial Settings → Discovery → Topic Validation → Topic validation (D-161, D-178): validate_calendar_topic_flow's Editorial Strategist
 * validates every new topic; these rules can turn a valid verdict into a Content audit suggestion on an existing article
 * (two or more competing articles: Technical SEO), and reject a topic below the owner's demand minimum.
 */
export function TopicValidationCard({ initial }: { initial: Settings }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initial.enabled);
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
      const body: Settings = { enabled, demand: { minImpressions: numOrNull(minImpressions), minSearchVolume: numOrNull(minVolume), whenNoData } };
      const res = await fetch("/api/admin/editorial/validation", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `Request failed (${res.status})`, issues: data.issues });
      else {
        setMsg({ ok: true, text: "Saved. The next validation run uses it." });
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
          <legend className="text-base font-semibold text-fg">Before a topic counts as valid</legend>
          <p className="text-sm text-fg-muted">
            Every new topic is validated by the <strong>Editorial Strategist</strong> (flow Validate calendar topics): relevance, freshness, search intent, SEO opportunity, originality, plausibility and overlap with your articles. It sees what Search Console shows about your own pages for the topic&apos;s queries whether or not the rules below are on. Its verdicts (valid, invalid, held, failed) show in each row&apos;s details on Editorial → Calendar.
          </p>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <span>
              <span className="block font-medium text-fg">Also apply the Search Console and demand rules</span>
              <span className="block text-fg-muted">
                A topic the strategist finds valid is checked once more. If one of your articles already ranks in the top 20 for its query in Search Console, the topic is not scheduled: it becomes a suggestion on that article in <strong>Content audit</strong> (answer the query there instead). If two or more of your articles rank for it, they already compete: the suggestion goes to <strong>Technical SEO</strong>. A topic below your demand minimum is rejected. Time-sensitive news is only checked for repeats. Every decision and its reason shows in each row&apos;s details on Editorial → Calendar, where <strong>Add anyway</strong> skips validation for one topic. Off: the strategist&apos;s verdict stands.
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
      <SaveBar label={busy ? "Saving…" : "Save topic validation"} what="topic validation" busy={busy} />
    </form>
  );
}
