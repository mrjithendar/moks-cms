import Link from "next/link";
import type { ReactNode } from "react";
import { AdminHeader } from "@/components/admin/ui";
import { Ago } from "@/components/crewai/Ago";
import { AutoRefresh } from "@/components/crewai/AutoRefresh";
import { RunFlowButton } from "@/components/crewai/RunFlowButton";
import { RunStatus } from "@/components/crewai/RunStatusIcon";
import { WorkflowActions } from "@/components/crewai/WorkflowActions";
import { ACTIVE_STATUSES, STATUS_LABELS } from "@/lib/crewai/flows";
import { formatDuration, formatUsd } from "@/lib/crewai/format";
import { describeEvents, TRIGGER_TEXT, workflowBoard, type WorkflowCard, type WorkflowStage } from "@/lib/editorial/workflows";

export const dynamic = "force-dynamic";
export const metadata = { title: "Workflows" };

const STAGES: WorkflowStage[] = ["Topics", "Research and drafting", "Quality", "Publication", "Performance"];

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-fg-subtle">{label}</dt>
      <dd className="mt-0.5 text-sm text-fg [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/** The last ten runs, oldest first, as small squares (the Overview's pattern). */
function Recent({ recent }: { recent: string[] }) {
  const tone: Record<string, string> = { succeeded: "bg-emerald-500", failed: "bg-red-500", timed_out: "bg-red-500", retrying: "bg-amber-600", running: "bg-amber-400", queued: "bg-slate-300 dark:bg-white/25", cancelled: "bg-slate-300 dark:bg-white/25", paused_budget: "bg-amber-600" };
  if (!recent.length) return <span className="text-fg-subtle">None yet</span>;
  const list = [...recent].reverse();
  return (
    <span className="inline-flex gap-0.5" role="img" aria-label={`Last ${list.length} runs, oldest first: ${list.map((s) => STATUS_LABELS[s] ?? s).join(", ")}`}>
      {list.map((s, i) => <span key={i} className={`h-3.5 w-2 rounded-sm ${tone[s] ?? "bg-slate-300"}`} title={STATUS_LABELS[s] ?? s} />)}
    </span>
  );
}

function trigger(c: WorkflowCard): string {
  const def = c.definition;
  if (!def) return c.missing ? "Not on this agent yet" : "Unknown while the agent is off";
  const parts: string[] = [];
  if (c.schedules.some((s) => s.enabled)) parts.push("schedule");
  const events = describeEvents(def);
  if (events) parts.push(events);
  if (def.triggers.approval) parts.push("an approval");
  if (def.triggers.manual) parts.push("a person");
  if (def.triggers.mcp) parts.push("the admin MCP");
  return parts.length ? parts.join(" · ") : "Another workflow";
}

function Card({ c }: { c: WorkflowCard }) {
  const last = c.last;
  const id = `wf-${c.name}`;
  const error = last && ["failed", "timed_out"].includes(last.status) ? last : c.lastFailure;
  const retry = c.definition?.retry;
  return (
    <li>
      <article aria-labelledby={id} className="rounded-xl border border-line bg-surface p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <h3 id={id} className="text-base font-semibold text-fg">
              <Link href={`/admin/crewai/flows/${c.name}`} className="hover:underline">{c.label}</Link>
            </h3>
            <p className="mt-0.5 font-mono text-xs text-fg-subtle [overflow-wrap:anywhere]">{c.name}</p>
          </div>
          <div className="shrink-0">{last ? <RunStatus status={last.status} /> : <span className="text-sm text-fg-subtle">{c.missing ? "Not deployed" : "Never run"}</span>}</div>
        </div>
        <p className="mt-2 text-sm text-fg-muted">{c.description}</p>
        <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-4">
          <Fact label="Last run">
            {last ? (
              <Link href={`/admin/crewai/runs/${last.runId}`} className="hover:underline">
                #{last.number ?? "?"} · <Ago iso={last.startedAt} />
              </Link>
            ) : (
              "None"
            )}
          </Fact>
          <Fact label="Next run">{c.nextAt ? <Ago iso={c.nextAt} /> : last?.status === "retrying" && last.nextAttemptAt ? <>retry <Ago iso={last.nextAttemptAt} /></> : "Not scheduled"}</Fact>
          <Fact label="Started by">{last ? TRIGGER_TEXT[last.triggeredBy] ?? last.triggeredBy : "—"}{last?.actor ? ` (${last.actor})` : ""}</Fact>
          <Fact label="Duration">{last ? (last.durationMs != null ? formatDuration(last.durationMs) : ACTIVE_STATUSES.includes(last.status) ? "Running" : "—") : "—"}</Fact>
          <Fact label="Attempts">
            {last ? `${last.attempt} of ${Math.max(last.attempt, last.maxAttempts)}` : "—"}
            {retry ? <span className="text-fg-subtle">{retry.retryable ? ` · retries on ${retry.on.join(", ")}` : " · no automatic retry"}</span> : null}
          </Fact>
          <Fact label="Triggers">{trigger(c)}</Fact>
          <Fact label="Last 7 days">
            {c.stats.runs7d} runs{c.stats.failed7d ? <span className="text-danger"> · {c.stats.failed7d} failed</span> : null}
            {c.stats.retried7d ? ` · ${c.stats.retried7d} retried` : ""} · {formatUsd(c.stats.cost7d)}
          </Fact>
          <Fact label="History"><Recent recent={c.recent} /></Fact>
        </dl>
        {error && (
          <div role="note" className="mt-4 rounded-lg border border-danger-line bg-danger-soft p-3 text-sm">
            <p className="font-medium text-danger-strong">
              {error.runId === last?.runId ? "Last run failed" : "Last failure"}
              {last && error.runId === last.runId && last.errorType ? ` (${last.errorType})` : ""} ·{" "}
              <Link className="underline" href={`/admin/crewai/runs/${error.runId}`}>run #{error.number ?? "?"}</Link>, <Ago iso={error.startedAt} />
            </p>
            {error.error && <p className="mt-1 whitespace-pre-wrap text-fg-muted [overflow-wrap:anywhere]">{error.error.slice(0, 600)}</p>}
          </div>
        )}
        {c.blocked && <p className="mt-3 text-sm text-fg-subtle">{c.blocked}</p>}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <RunFlowButton flow={c.name} label={c.label} schema={c.definition?.inputs_schema ?? null} blocked={c.blocked} />
          <WorkflowActions runId={last?.runId ?? null} status={last?.status ?? null} label={c.label} blocked={c.blocked} />
          <Link href={`/admin/crewai/runs?flow=${c.name}`} className="inline-flex min-h-9 items-center px-2 text-sm font-medium text-fg-muted hover:text-fg hover:underline">All runs</Link>
          <Link href={`/admin/crewai/flows/${c.name}`} className="inline-flex min-h-9 items-center px-2 text-sm font-medium text-fg-muted hover:text-fg hover:underline">Details</Link>
        </div>
      </article>
    </li>
  );
}

/**
 * AI & automation → Workflows (D-183): the ten editorial workflows, grouped by stage, each with its latest run, next
 * run, trigger, duration, error, attempts and history; Run, Retry and Cancel go through the console's own API (admins
 * only, audit-logged). Read from the database, so it shows while the agent is off; definitions need the agent.
 */
export default async function WorkflowsPage() {
  const board = await workflowBoard();
  const live = board.cards.some((c) => c.last && ACTIVE_STATUSES.includes(c.last.status));
  const missing = board.cards.filter((c) => c.missing);
  return (
    <>
      <AutoRefresh active={live} seconds={10} />
      <AdminHeader
        title="Workflows"
        description="The editorial workflows from topic discovery to publication and performance: when each last ran and how it went, when it runs next, and what failed. Run, retry or cancel here; open a run for its steps, logs and agents."
        actions={<Link href="/admin/crewai/runs" className="text-sm font-medium text-fg-muted hover:text-fg hover:underline">All runs</Link>}
      />
      {!board.agent.reachable && (
        <p role="status" className="mb-6 rounded-lg border border-warning-line bg-warning-soft p-3 text-sm text-warning-strong">
          The SEO agent did not answer ({board.agent.error}), so triggers, retry policies and Run are unavailable. Run history below is from the database.
        </p>
      )}
      {missing.length > 0 && (
        <p role="status" className="mb-6 rounded-lg border border-line bg-surface-muted p-3 text-sm text-fg-muted">
          Not on the running SEO agent yet: {missing.map((c) => c.label).join(", ")}. They appear here once the agent that defines them is deployed.
        </p>
      )}
      <div className="space-y-8">
        {STAGES.map((stage) => {
          const cards = board.cards.filter((c) => c.stage === stage);
          if (!cards.length) return null;
          return (
            <section key={stage} aria-labelledby={`stage-${stage}`}>
              <h2 id={`stage-${stage}`} className="mb-3 text-sm font-semibold uppercase tracking-wide text-fg-subtle">{stage}</h2>
              <ul className="space-y-3">{cards.map((c) => <Card key={c.name} c={c} />)}</ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
