"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card, StatusPill } from "@/components/admin/ui";
import { ApiButton } from "@/components/seo/ApiButton";
import { Alert, Button, Field, Input, Textarea } from "@/components/ui/form";
import { X_ENDPOINTS, X_ENDPOINT_LABELS, type DiscoverySettings, type XCapabilities, type XCapabilityState } from "@/lib/editorial/discovery-policy";

const STATE_LABEL: Record<XCapabilityState, string> = {
  available: "open",
  rate_limited: "open (rate-limited now)",
  not_permitted: "not in this access",
  needs_user_context: "needs a user sign-in",
  no_credits: "no credits",
  unauthorized: "token refused",
  error: "error",
};
const PILL: Record<XCapabilityState, string> = { available: "ok", rate_limited: "degraded", not_permitted: "not configured", needs_user_context: "not configured", no_credits: "down", unauthorized: "down", error: "down" };

const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));
const fmt = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "never");

type Run = { status: string; at: string; error: string | null; topics: number | null; created: number | null; updated: number | null; notes?: Record<string, string> };
/** Why a source gave nothing in a run (D-174), by source. */
const NOTE_LABEL: Record<string, string> = { x: "X", news: "News", gaps: "Search Console gaps", ideas: "Content ideas" };

/**
 * Editorial calendar → Settings → Topic discovery (D-150): the switch, the sources (X trends and searches, the content
 * sources, Search Console gaps and content ideas), the spam filters that need a number (each applies only when set),
 * which X endpoints this account may call (Check X access), Run now and the last runs. Nothing is ranked or put on the
 * calendar from here.
 */
export function TopicDiscoveryCard({ initial, capabilities, xTokenSet, timeZone, runs }: { initial: DiscoverySettings; capabilities: XCapabilities | null; xTokenSet: boolean; timeZone: string; runs: Run[] }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [woeids, setWoeids] = useState(initial.x.woeids.join(", "));
  const [queries, setQueries] = useState(initial.x.queries.join("\n"));
  const [nums, setNums] = useState({ postsPerQuery: initial.x.postsPerQuery?.toString() ?? "", minFollowers: initial.x.minFollowers?.toString() ?? "", minAccountAgeDays: initial.x.minAccountAgeDays?.toString() ?? "", minEngagement: initial.x.minEngagement?.toString() ?? "", windowHours: initial.news.windowHours?.toString() ?? "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const body: DiscoverySettings = {
      ...s,
      x: {
        ...s.x,
        woeids: woeids.split(/[\s,]+/).filter(Boolean).map(Number),
        queries: queries.split("\n").map((q) => q.trim()).filter(Boolean),
        postsPerQuery: numOrNull(nums.postsPerQuery),
        minFollowers: numOrNull(nums.minFollowers),
        minAccountAgeDays: numOrNull(nums.minAccountAgeDays),
        minEngagement: numOrNull(nums.minEngagement),
      },
      news: { ...s.news, windowHours: numOrNull(nums.windowHours) },
    };
    try {
      const res = await fetch("/api/admin/editorial/discovery/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `Request failed (${res.status})`, issues: data.issues });
      else {
        setMsg({ ok: true, text: "Saved. The next discovery run uses it." });
        router.refresh();
      }
    } catch {
      setMsg({ ok: false, text: "Could not reach the server." });
    } finally {
      setBusy(false);
    }
  }

  const n = (k: keyof typeof nums, label: string, hint: string, min: number, max: number) => (
    <Field label={label} htmlFor={`td-${k}`} optional hint={hint}>
      <Input id={`td-${k}`} type="number" inputMode="numeric" min={min} max={max} value={nums[k]} onChange={(e) => setNums((p) => ({ ...p, [k]: e.target.value }))} />
    </Field>
  );

  return (
    <div className="space-y-6">
      <form onSubmit={save} className="space-y-6">
        <Card>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} className="mt-1" />
            <span>
              <span className="block font-medium text-fg">Discover topics</span>
              <span className="block text-fg-muted">The Topic discovery flow gathers topics from the sources below and keeps them with their measurements. It runs when you press Run now, or on a schedule you add in AI &amp; automation → Schedules (flow Topic discovery). Nothing is written, scheduled or published by discovery itself.</span>
            </span>
          </label>
        </Card>

        <Card>
          <fieldset className="space-y-4">
            <legend className="text-base font-semibold text-fg">X (Twitter)</legend>
            {!xTokenSet && <p className="text-sm text-fg-muted">No X bearer token is set: X is skipped. Add it under Settings → Integrations → X API.</p>}
            <Field label="Trends for places" htmlFor="td-woeids" optional hint="Yahoo WOEIDs separated by commas (1 is worldwide). Empty: trends are not read. Each place is one request per run.">
              <Input id="td-woeids" value={woeids} onChange={(e) => setWoeids(e.target.value)} placeholder="1, 23424848" />
            </Field>
            <Field label="Searches" htmlFor="td-queries" optional hint={'One per line: "Label | X search query". Each is up to two requests per run (post counts for growth, and recent posts for engagement), only where your access allows.'}>
              <Textarea id="td-queries" rows={4} value={queries} onChange={(e) => setQueries(e.target.value)} placeholder="Kubernetes | kubernetes OR k8s -is:retweet lang:en" />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={s.x.useSpikeTopics} onChange={(e) => setS({ ...s, x: { ...s.x, useSpikeTopics: e.target.checked } })} />
              Also search the X topic spikes topics (Data sources)
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              {n("postsPerQuery", "Posts read per search", "Empty: X's minimum, 10.", 10, 100)}
              {n("minEngagement", "Minimum engagement per post", "Likes + reposts + replies + quotes. Empty: not applied.", 0, 1_000_000)}
              {n("minFollowers", "Minimum author followers", "Empty: not applied.", 0, 10_000_000)}
              {n("minAccountAgeDays", "Minimum author account age (days)", "Empty: not applied.", 0, 10_000)}
            </div>
            <p className="text-xs text-fg-subtle">Always dropped: possibly sensitive posts, promotional wording, posts with almost no text, more than five hashtags, and copies of a post already kept. X requests count towards X topic spikes&apos; monthly request cap.</p>
          </fieldset>
        </Card>

        <Card>
          <fieldset className="space-y-4">
            <legend className="text-base font-semibold text-fg">News and SEO sources</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={s.news.enabled} onChange={(e) => setS({ ...s, news: { ...s.news, enabled: e.target.checked } })} />
              Content sources (fetched in the same run; their stories are merged into topics)
            </label>
            {n("windowHours", "Stories from the last hours", "Empty: since the previous discovery run.", 1, 720)}
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={s.seo.contentGaps} onChange={(e) => setS({ ...s, seo: { ...s.seo, contentGaps: e.target.checked } })} />
              Search Console gaps (queries with demand that no article answers)
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={s.seo.contentIdeas} onChange={(e) => setS({ ...s, seo: { ...s.seo, contentIdeas: e.target.checked } })} />
              Content ideas (Promotion: page-two queries, Reddit threads)
            </label>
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
          {busy ? "Saving…" : "Save topic discovery"}
        </Button>
      </form>

      <Card>
        <h3 className="text-base font-semibold text-fg">X access</h3>
        <p className="mt-1 text-sm text-fg-muted">Which endpoints this account may call, as X answered the last check ({fmt(capabilities?.checkedAt ?? null, timeZone)}). Discovery calls only the open ones.</p>
        <ul className="mt-3 divide-y divide-line text-sm">
          {X_ENDPOINTS.map((id) => {
            const c = capabilities?.endpoints[id];
            return (
              <li key={id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                <span className="min-w-0">
                  <span className="block font-medium text-fg">{X_ENDPOINT_LABELS[id]}</span>
                  {c && <span className="block text-fg-muted [overflow-wrap:anywhere]">{c.detail}</span>}
                </span>
                {c ? <StatusPill status={PILL[c.state]} /> : <span className="text-fg-subtle">not checked</span>}
                {c && <span className="sr-only">{STATE_LABEL[c.state]}</span>}
              </li>
            );
          })}
        </ul>
        {xTokenSet && (
          <div className="mt-3">
            <ApiButton url="/api/admin/editorial/discovery/x-capabilities" label="Check X access" confirm="Ask X about each endpoint? This sends four requests, counted against X's monthly request cap." />
          </div>
        )}
      </Card>

      <Card>
        <h3 className="text-base font-semibold text-fg">Runs</h3>
        {runs.length === 0 ? (
          <p className="mt-1 text-sm text-fg-muted">No discovery run yet.</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm text-fg-muted">
            {runs.map((r) => (
              <li key={r.at}>
                {fmt(r.at, timeZone)}: {r.status}
                {r.topics !== null && `, ${r.topics} topics (${r.created ?? 0} new, ${r.updated ?? 0} seen before)`}
                {r.error && ` (${r.error})`}
                {r.notes && Object.keys(r.notes).length > 0 && (
                  <span className="mt-0.5 block space-y-0.5 text-xs text-fg-subtle">
                    {Object.entries(r.notes).map(([k, v]) => (
                      <span key={k} className="block [overflow-wrap:anywhere]">
                        {NOTE_LABEL[k] ?? k}: {v}
                      </span>
                    ))}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {initial.enabled && <ApiButton url="/api/admin/editorial/discovery/run" label="Run now" followHref />}
          <Link className="text-sm underline" href="/admin/crewai/runs?flow=editorial_discovery_flow">
            All discovery runs
          </Link>
        </div>
      </Card>
    </div>
  );
}
