import Link from "@/components/admin/AdminLink";
import { DEFAULT_THRESHOLD_VERSION } from "@/lib/seo-intel/attention/settings";
import type { attentionOverview } from "@/lib/seo-intel/attention/store";
import { AttentionControls } from "./AttentionControls";

/**
 * Recommendations → "Pages that need attention" (KAN-222, D-427): the attention scan's last run, its issues ranked by
 * score with their reasons, affected queries and possible correlations, the suggestion and Calendar item each is attached
 * to, and the windows before and after an accepted refresh. Read only, apart from the controls.
 */
type Overview = Awaited<ReturnType<typeof attentionOverview>>;

const KIND: Record<string, string> = { sustained_loss: "Sustained loss", cannibalisation: "Pages sharing a query", volatility: "Volatile positions" };
const VERDICT: Record<string, string> = {
  sustained_loss: "sustained loss",
  single_dip: "one dip (not yet a loss)",
  seasonal: "seasonal change",
  ingestion_gap: "not judged: missing sync days",
  insufficient_data: "too little data",
  no_loss: "no loss",
};
const n0 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Intl.NumberFormat("en").format(Math.round(v)) : "—");

function Windows({ w }: { w: Record<string, unknown> }) {
  const list = (Array.isArray(w.windows) ? w.windows : [w]) as { start?: string; end?: string; clicks?: number; impressions?: number; missingDays?: string[] }[];
  return (
    <ul className="space-y-0.5">
      {list.map((x, i) => (
        <li key={i} className="tabular-nums">
          {x.start}..{x.end}: {n0(x.clicks)} clicks, {n0(x.impressions)} impressions{x.missingDays?.length ? ` (${x.missingDays.length} day(s) not synced)` : ""}
        </li>
      ))}
    </ul>
  );
}

export function AttentionSection({ data }: { data: Overview }) {
  const { settings, lastScan, issues } = data;
  const verdicts = (lastScan?.summary?.verdicts ?? {}) as Record<string, number>;
  const open = issues.filter((i) => i.state === "open");
  return (
    <details className="group mb-6 rounded-lg border border-line p-4" open={open.length > 0}>
      <summary className="cursor-pointer list-none font-semibold text-fg [&::-webkit-details-marker]:hidden">
        Pages that need attention <span className="font-normal text-fg-subtle">· {open.length} open{settings.paused ? " · new suggestions paused" : ""}</span>
      </summary>
      <div className="mt-3 space-y-4 text-sm">
        <p className="text-fg-muted">
          Search Console, Google Analytics and tracked ranks per page, query, market and device, compared over consecutive windows of {settings.thresholds.windowDays} days. A loss must last{" "}
          {settings.thresholds.sustainWindows} windows; seasonal changes, days Search Console did not sync and redirected URLs are accounted for. Each issue is at most one suggestion below; nothing is rewritten or
          published, and a suggestion you decided on stays decided.
        </p>
        <AttentionControls paused={settings.paused} pausedBy={settings.pausedBy} thresholds={settings.thresholds} custom={settings.thresholdVersion !== DEFAULT_THRESHOLD_VERSION} />
        <p className="text-xs text-fg-subtle">
          Thresholds {settings.thresholdVersion}
          {settings.pausedBy === "environment" ? " · paused by SEO_ATTENTION_PAUSED in the deployment" : ""} · documented search engine updates on file: {data.changes}
          {lastScan ? ` · last scan ${lastScan.finishedAt?.slice(0, 16).replace("T", " ")} UTC on data to ${lastScan.asOf ?? "—"}` : " · not scanned yet"}
        </p>
        {lastScan && Object.keys(verdicts).length > 0 && (
          <p className="text-xs text-fg-muted">
            Pages judged: {Object.entries(verdicts).map(([k, v]) => `${v} ${VERDICT[k] ?? k}`).join(" · ")}
            {typeof lastScan.summary?.note === "string" ? ` · ${lastScan.summary.note}` : ""}
          </p>
        )}
        {issues.length === 0 ? (
          <p className="text-fg-muted">No issues found yet.</p>
        ) : (
          <ol className="divide-y divide-line rounded-lg border border-line">
            {issues.map((i) => (
              <li key={i.issueKey} className="space-y-1 px-3 py-2">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <strong className="text-fg">{KIND[i.kind] ?? i.kind}</strong>
                  <span className="[overflow-wrap:anywhere]">{i.articleId ? <Link className="underline" href={`/admin/posts/${i.articleId}/insights`}>{i.articleTitle ?? i.path}</Link> : i.path}</span>
                  {i.query && <span className="text-fg-muted">· &ldquo;{i.query}&rdquo;</span>}
                  <span className="text-xs text-fg-subtle">
                    · score {Math.round(i.score * 100)}/100 · confidence {i.confidence} · {i.state} · seen {i.seenCount}×
                  </span>
                </p>
                <ul className="list-disc pl-5 text-fg-muted">
                  {i.reasons.map((r, k) => (
                    <li key={k}>{r}</li>
                  ))}
                </ul>
                <p className="text-xs text-fg-subtle">
                  {i.recommendationId ? `Suggestion: ${i.reviewStatus ?? "—"}${i.implementationStatus && i.implementationStatus !== "not_started" ? `, ${i.implementationStatus.replace(/_/g, " ")}` : ""}` : i.kind === "volatility" ? "Watch only: no suggestion." : "No suggestion (paused or over the limit per scan)."}
                  {i.calendarId ? (
                    <>
                      {" · Calendar item: "}
                      <Link className="underline" href={`/admin/calendar?open=c:${i.calendarId}`}>
                        {i.calendarTitle ?? "open"}
                      </Link>
                    </>
                  ) : (
                    " · no Calendar item for this page"
                  )}
                </p>
                {i.beforeWindow && (
                  <div className="rounded border border-line bg-surface-muted p-2 text-xs">
                    <p className="font-semibold text-fg-muted">Accepted refresh: before and after (an observation, not its effect)</p>
                    <p className="mt-1 font-medium">Before</p>
                    <Windows w={i.beforeWindow} />
                    <p className="mt-1 font-medium">After</p>
                    {i.afterWindow ? <Windows w={i.afterWindow} /> : <p>Measured once the refresh is marked implemented and Search Console covers the whole window after it.</p>}
                    <p className="mt-1 text-fg-subtle">{String(i.beforeWindow.note ?? "")}</p>
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </details>
  );
}
