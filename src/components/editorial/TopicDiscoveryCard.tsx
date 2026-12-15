"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card, StatusPill } from "@/components/admin/ui";
import { ApiButton } from "@/components/seo/ApiButton";
import { SaveBar } from "@/components/admin/SaveBar";
import { Alert, Field, Input, Textarea } from "@/components/ui/form";
import { DISCOVERY_SOURCE_LABELS, DISCOVERY_SOURCES, X_ENDPOINTS, X_ENDPOINT_LABELS, type DiscoverySettings, type DiscoverySource, type XCapabilities, type XCapabilityState } from "@/lib/editorial/discovery-policy";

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
const NOTE_LABEL: Record<string, string> = { x: "X", news: "News", gaps: "Search Console gaps", ideas: "Content ideas", dataforseo: "DataForSEO" };
/** Each source's state (seo_discovery_sources): when it was last asked, its outcome, when it is due again. */
export type SourceState = { source: DiscoverySource; due: boolean; reason: string | null; nextDueAt: string | null; failures: number; lastStatus: string | null; lastAttemptAt: string | null; lastError: string | null; lastNote: string | null; lastFound: number | null };
const SOURCE_PILL: Record<string, string> = { succeeded: "ok", empty: "ok", failed: "down", skipped: "not configured" };

/**
 * Editorial → Editorial Settings → Discovery → Topic Discovery (D-150, D-178): the switch, the sources (X trends and searches,
 * DataForSEO keyword ideas, the content sources, Search Console gaps and content ideas), each source's rate limit and
 * state, the spam filters that need a number (each applies only when set), which X endpoints this account may call
 * (Check X access), Run now and the last runs. Nothing is validated, ranked or put on the calendar from here.
 */
export function TopicDiscoveryCard({ initial, capabilities, xTokenSet, timeZone, runs, sources = [] }: { initial: DiscoverySettings; capabilities: XCapabilities | null; xTokenSet: boolean; timeZone: string; runs: Run[]; sources?: SourceState[] }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [woeids, setWoeids] = useState(initial.x.woeids.join(", "));
  const [queries, setQueries] = useState(initial.x.queries.join("\n"));
  const [seeds, setSeeds] = useState(initial.dataforseo.seeds.join("\n"));
  const [intervals, setIntervals] = useState<Record<DiscoverySource, string>>(Object.fromEntries(DISCOVERY_SOURCES.map((k) => [k, initial.intervals[k]?.toString() ?? ""])) as Record<DiscoverySource, string>);
  const [nums, setNums] = useState({ maxIdeas: initial.dataforseo.maxIdeas?.toString() ?? "",  postsPerQuery: initial.x.postsPerQuery?.toString() ?? "", minFollowers: initial.x.minFollowers?.toString() ?? "", minAccountAgeDays: initial.x.minAccountAgeDays?.toString() ?? "", minEngagement: initial.x.minEngagement?.toString() ?? "", windowHours: initial.news.windowHours?.toString() ?? "" });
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
      dataforseo: { seeds: seeds.split("\n").map((q) => q.trim()).filter(Boolean), maxIdeas: numOrNull(nums.maxIdeas) },
      intervals: Object.fromEntries(DISCOVERY_SOURCES.map((k) => [k, numOrNull(intervals[k])])) as DiscoverySettings["intervals"],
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
              <span className="block text-fg-muted">The flow Find content topics runs every hour (its schedule in AI &amp; automation → Schedules) and asks each source below only when it is due (Rate limits). It keeps only new topics, with their sources, times and measurements, and the flow Validate calendar topics then validates them. Nothing is written, scheduled or published by discovery itself. While this is off the runs do nothing.</span>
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
              Also search the X topic spikes topics (the X topic spikes section of these settings)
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
            {n("windowHours", "Stories from the last hours", "Empty: since the content sources were last read.", 1, 720)}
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

        <Card>
          <fieldset className="space-y-4">
            <legend className="text-base font-semibold text-fg">DataForSEO keyword ideas</legend>
            <Field label="Seed keywords" htmlFor="td-seeds" optional hint="One per line. DataForSEO Labs suggests related keywords with their search volume and difficulty (Live, about $0.01 a request plus $0.0001 per idea, within the monthly DataForSEO budget in Settings → Integrations → DataForSEO). Empty: DataForSEO is not asked. Set an interval below. Changing the seed keywords makes DataForSEO eligible on the next scheduled run, subject to budget and retry backoff.">
              <Textarea id="td-seeds" rows={3} value={seeds} onChange={(e) => setSeeds(e.target.value)} placeholder={"kubernetes operator\nterraform modules"} />
            </Field>
            {n("maxIdeas", "Ideas per request", "Empty: DataForSEO's own default (up to 700).", 1, 1000)}
          </fieldset>
        </Card>

        <Card>
          <fieldset className="space-y-4">
            <legend className="text-base font-semibold text-fg">Rate limits</legend>
            <p className="text-sm text-fg-muted">The minimum minutes between two scheduled requests to each source. Empty: skipped on scheduled runs (still runnable via Run now, except DataForSEO, which requires both seed keywords and an interval). Defaults: Content sources 60, Content ideas 60, X 360, Search Console gaps 1440, DataForSEO empty. X keeps its monthly request cap and each content source its own fetch interval. A source that fails is asked again after 1 minute, then 2, 4 … up to 6 hours; the others carry on.</p>
            <div className="grid gap-4 sm:grid-cols-2">
              {DISCOVERY_SOURCES.map((k) => (
                <Field key={k} label={`${DISCOVERY_SOURCE_LABELS[k]} (minutes)`} htmlFor={`td-int-${k}`} optional hint={k === "dataforseo" ? "Empty: DataForSEO is not asked." : "Empty: skipped on scheduled runs (Run now only)."}>
                  <Input id={`td-int-${k}`} type="number" inputMode="numeric" min={1} max={10080} value={intervals[k]} onChange={(e) => setIntervals((p) => ({ ...p, [k]: e.target.value }))} />
                </Field>
              ))}
            </div>
            {sources.length > 0 && (
              <ul className="divide-y divide-line text-sm">
                {sources.map((x) => (
                  <li key={x.source} className="flex flex-wrap items-start justify-between gap-2 py-2">
                    <span className="min-w-0">
                      <span className="block font-medium text-fg">{DISCOVERY_SOURCE_LABELS[x.source]}</span>
                      <span className="block text-fg-muted [overflow-wrap:anywhere]">
                        Last asked {fmt(x.lastAttemptAt, timeZone)}
                        {x.lastFound !== null && x.lastStatus !== "failed" && `, ${x.lastFound} found`}
                        {x.reason ? ` · ${x.reason}` : x.due ? " · due now" : ""}
                      </span>
                      {(x.lastError || x.lastNote) && <span className="block text-xs text-fg-subtle [overflow-wrap:anywhere]">{x.lastError ?? x.lastNote}</span>}
                    </span>
                    {x.lastStatus ? <StatusPill status={SOURCE_PILL[x.lastStatus] ?? "unknown"} /> : <span className="text-fg-subtle">not asked yet</span>}
                  </li>
                ))}
              </ul>
            )}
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
        <SaveBar label={busy ? "Saving…" : "Save topic discovery"} what="topic discovery" busy={busy} />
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
          <Link className="text-sm underline" href="/admin/crewai/runs?flow=find_content_topics_flow">
            All discovery runs
          </Link>
        </div>
      </Card>
    </div>
  );
}
