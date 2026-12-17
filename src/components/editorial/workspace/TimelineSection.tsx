"use client";

import { useState } from "react";
import Link from "@/components/admin/AdminLink";
import type { TimelineEntry, TimelinePage, TimelineStage } from "@/lib/editorial/timeline";

/**
 * KAN-180 (D-392): a Calendar item's execution timeline, inside its details as one expandable section (no tab, no new
 * page). Every run in the item's lineage with its cost, tokens, calls, inputs and outputs summary, error, trace id and
 * links, merged in time order with lifecycle changes, pipeline states and audited admin actions. Paged on the server
 * (GET /api/admin/editorial/workspace/timeline); it opens on the newest page. Read only. Client side: types only from
 * lib/editorial/timeline (it reaches the database).
 *
 * KAN-205 (D-410): each run has an expandable "Stage details" part from its stage records: stage and attempt, models,
 * prompt version and digest, configuration digest, skills, tokens, cost and where the cost came from, and its trace.
 * Missing telemetry reads as missing ("no stage details recorded", "no trace recorded"); trace ids and links come
 * only for admins (the server leaves them out for anyone else).
 */

const KIND_LABEL: Record<TimelineEntry["kind"], string> = { run: "Flow run", lifecycle: "Lifecycle", event: "Pipeline", audit: "Admin action" };

/** Dollars with cents; a fraction of a cent keeps four places so a small run never reads as free (as the AI cost section). */
const money = (v: number) => (v > 0 && v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

const when = (iso: string, tz: string) => new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

const duration = (ms: number | null) => {
  if (ms === null) return null;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 120) return `${m} min ${s % 60}s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
};

function Fields({ label, fields }: { label: string; fields: TimelineEntry["inputs"] }) {
  if (!fields.length) return null;
  return (
    <p className="mt-1 text-xs text-fg-subtle [overflow-wrap:anywhere]">
      <span className="font-medium text-fg-muted">{label}:</span> {fields.map((f) => `${f.key} ${f.value}`).join(" · ")}
    </p>
  );
}

const COST_SOURCE: Record<TimelineStage["costSource"], string> = { litellm_header: "priced by LiteLLM", estimated: "estimated", unknown: "cost source unknown" };

function Stage({ s }: { s: TimelineStage }) {
  const facts = [
    `attempt ${s.attempt}`,
    s.status + (s.errorType ? ` (${s.errorType})` : ""),
    s.models.length ? s.models.join(", ") : null,
    s.promptVersion ? `prompt ${s.promptVersion}${s.promptDigest ? ` #${s.promptDigest}` : ""}` : null,
    `config #${s.configDigest}`,
    s.skills.length ? `skills ${s.skills.join(", ")}` : null,
    `${s.tokens.toLocaleString("en-GB")} tokens`,
    `${s.llmCalls} model call${s.llmCalls === 1 ? "" : "s"}`,
    `cost ${money(s.costUsd)} (${COST_SOURCE[s.costSource]})`,
    duration(s.durationMs) && `took ${duration(s.durationMs)}`,
  ].filter(Boolean);
  return (
    <li className="min-w-0" data-timeline-stage={s.stage}>
      <p className="text-xs text-fg-subtle [overflow-wrap:anywhere]">
        <span className="font-medium text-fg-muted">{s.stage}:</span> {facts.join(" · ")}
      </p>
      <p className="text-xs text-fg-subtle [overflow-wrap:anywhere]">
        {s.traceUrl ? (
          <a className="link" href={s.traceUrl} target="_blank" rel="noreferrer noopener">
            Trace {s.traceId}
          </a>
        ) : s.traceId ? (
          `trace ${s.traceId}`
        ) : s.traced ? (
          "trace recorded"
        ) : (
          "no trace recorded"
        )}
      </p>
    </li>
  );
}

function Stages({ stages }: { stages: TimelineStage[] }) {
  return (
    <details className="mt-1 min-w-0 text-xs" data-timeline-stages>
      <summary className="cursor-pointer text-fg-muted">Stage details ({stages.length})</summary>
      {stages.length ? (
        <ul className="mt-1 min-w-0 space-y-1">
          {stages.map((s) => (
            <Stage key={`${s.stage}:${s.attempt}:${s.startedAt}`} s={s} />
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-xs text-fg-subtle">No stage details recorded for this run.</p>
      )}
    </details>
  );
}

function Entry({ e, tz }: { e: TimelineEntry; tz: string }) {
  const facts = [
    e.stageLabel,
    e.kind === "run" && e.outcome,
    duration(e.durationMs) && `took ${duration(e.durationMs)}`,
    e.costUsd !== null && `cost ${money(e.costUsd)}`,
    e.tokens ? `${e.tokens.toLocaleString("en-GB")} tokens` : null,
    e.calls !== null && `${e.calls} model call${e.calls === 1 ? "" : "s"}`,
    e.maxAttempts !== null && e.maxAttempts > 1 && `attempt ${e.attempt} of ${e.maxAttempts}`,
    e.step && e.outcome === "running" && `now: ${e.step}`,
    e.actor && `by ${e.actor}`,
  ].filter(Boolean);
  return (
    <li className="min-w-0 rounded-md border border-line px-3 py-2" data-timeline-entry={e.kind}>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <time className="text-xs tabular-nums text-fg-subtle" dateTime={e.at}>
          {when(e.at, tz)}
        </time>
        <span className="text-xs text-fg-subtle">{KIND_LABEL[e.kind]}</span>
        <span className={`min-w-0 font-medium [overflow-wrap:anywhere] ${e.failed ? "text-danger" : "text-fg"}`}>{e.title}</span>
      </div>
      {facts.length > 0 && <p className="mt-1 text-xs text-fg-subtle [overflow-wrap:anywhere]">{facts.join(" · ")}</p>}
      {e.error && <p className="mt-1 text-xs text-danger [overflow-wrap:anywhere]">{e.error}</p>}
      {e.note && <p className="mt-1 text-xs text-fg-subtle [overflow-wrap:anywhere]">{e.note}</p>}
      <Fields label={e.kind === "run" ? "Inputs" : "Detail"} fields={e.inputs} />
      <Fields label="Outputs" fields={e.outputs} />
      {e.checkpoint && (
        <p className="mt-1 text-xs text-fg-subtle">
          {e.checkpoint.reused ? `Resumed: ${e.checkpoint.stage} reused from a checkpoint` : `Resumed: ${e.checkpoint.stage} ran again (${e.checkpoint.reason ?? "no checkpoint"})`}
        </p>
      )}
      {(e.traceId || e.runId || e.transcripts) && (
        <p className="mt-1 text-xs text-fg-subtle [overflow-wrap:anywhere]">
          {[e.runId && `run ${e.runId}`, e.traceId && `trace ${e.traceId}`, e.transcripts ? `${e.transcripts} transcript${e.transcripts === 1 ? "" : "s"} kept` : null].filter(Boolean).join(" · ")}
        </p>
      )}
      {e.kind === "run" && e.stages && <Stages stages={e.stages} />}
      {e.links.length > 0 && (
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
          {e.links.map((l) => (
            <Link key={l.href + l.label} className="link" href={l.href}>
              {l.label}
            </Link>
          ))}
        </p>
      )}
    </li>
  );
}

export function TimelineSection({ rowKey, first, tz }: { rowKey: string; first: TimelinePage; tz: string }) {
  const [page, setPage] = useState<TimelinePage>(first);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(n: number) {
    setBusy(true);
    setError(null);
    try {
      const q = new URLSearchParams({ key: rowKey, page: String(n), size: String(page.pageSize) });
      const res = await fetch(`/api/admin/editorial/workspace/timeline?${q}`);
      const data = (await res.json().catch(() => ({}))) as TimelinePage & { error?: string };
      if (!res.ok) setError(data.error ?? `Could not load the timeline (${res.status}).`);
      else setPage(data);
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  if (!page.total) return <p>Nothing has been recorded for this item yet.</p>;
  const startIndex = (page.page - 1) * page.pageSize + 1;
  return (
    <div className="min-w-0 space-y-2" data-timeline>
      <p>
        {page.total} entr{page.total === 1 ? "y" : "ies"} · {page.runs} flow run{page.runs === 1 ? "" : "s"}
        {page.failedRuns > 0 && `, ${page.failedRuns} failed`} · AI cost {money(page.costUsd)}
      </p>
      {error && (
        <p className="text-danger" role="alert">
          {error}
        </p>
      )}
      <ol className="space-y-2" aria-busy={busy}>
        {page.entries.map((e) => (
          <Entry key={e.id} e={e} tz={tz} />
        ))}
      </ol>
      {page.pages > 1 && (
        <p className="flex flex-wrap items-center gap-3 text-xs">
          <span>
            {startIndex}–{startIndex + page.entries.length - 1} of {page.total}, oldest first
          </span>
          <button type="button" className="link" disabled={busy || page.page <= 1} onClick={() => void load(page.page - 1)}>
            Earlier
          </button>
          <button type="button" className="link" disabled={busy || page.page >= page.pages} onClick={() => void load(page.page + 1)}>
            Later
          </button>
        </p>
      )}
    </div>
  );
}
