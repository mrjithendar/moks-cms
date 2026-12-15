import Link from "@/components/admin/AdminLink";
import { notFound } from "next/navigation";
import { AdminHeader, Card, Table, td, th } from "@/components/admin/ui";
import { Ago } from "@/components/crewai/Ago";
import { formatDuration, formatTokens, formatUsd, percent } from "@/lib/crewai/format";
import { flowLabel } from "@/lib/crewai/flows";
import { AGENT_REF, agentExecutions, agentStats, hasAgentExecutions, type AgentExecution, type AgentStats } from "@/lib/editorial/agents";
import { agentCatalogue, type AgentDefinition } from "@/lib/seo-agent/client";

export const dynamic = "force-dynamic";

const PAGE = 50;
const DAYS = 30;
const STATUS_TEXT = { completed: "Completed", failed: "Failed", budget: "Stopped: budget" } as const;

export async function generateMetadata({ params }: { params: Promise<{ ref: string }> }) {
  return { title: `${(await params).ref} · Agents` };
}

/**
 * One agent (D-183): its definition (role, goal, responsibilities, tools, model and where it comes from, limits, input and
 * output models, skills) and every execution, newest first, with the run it was part of, its model, attempts, tokens,
 * cost, time, error, skills and tools. `?errors=1` lists only the executions that did not complete.
 */
export default async function AgentPage({ params, searchParams }: { params: Promise<{ ref: string }>; searchParams: Promise<{ errors?: string; page?: string }> }) {
  const { ref } = await params;
  const q = await searchParams;
  if (!AGENT_REF.test(ref)) notFound();
  const onlyErrors = q.errors === "1";
  const page = Math.max(1, Number.parseInt(q.page ?? "1", 10) || 1);
  const [cat, ready] = await Promise.all([agentCatalogue().catch(() => null), hasAgentExecutions().catch(() => false)]);
  const def: AgentDefinition | null = cat?.agents.find((a) => a.ref === ref) ?? null;
  if (cat && !def) notFound();
  const [rows, stats] = ready ? await Promise.all([agentExecutions(ref, { status: onlyErrors ? "errors" : null, limit: PAGE + 1, offset: (page - 1) * PAGE }), agentStats({ days: DAYS })]) : [[] as AgentExecution[], new Map<string, AgentStats>()];
  const s = stats.get(ref);
  const more = rows.length > PAGE;
  const list = rows.slice(0, PAGE);
  const href = (p: number, errors = onlyErrors) => `/admin/crewai/agents/${ref}?${new URLSearchParams({ ...(errors ? { errors: "1" } : {}), ...(p > 1 ? { page: String(p) } : {}) })}`;
  return (
    <>
      <AdminHeader title={def?.name ?? ref} description={def?.role} breadcrumbs={[{ href: "/admin/crewai/agents", label: "Agents" }]} />
      {!cat && <p role="status" className="mb-6 rounded-lg border border-warning-line bg-warning-soft p-3 text-sm text-warning-strong">The SEO agent did not answer, so this agent&apos;s definition is unavailable. Its executions are below.</p>}
      {def && (
        <div className="mb-8 grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <h2 className="text-sm font-semibold text-fg">What it does</h2>
            <p className="mt-2 text-sm text-fg-muted">{def.goal}</p>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-fg-muted">{def.responsibilities.map((r) => <li key={r}>{r}</li>)}</ul>
            <h3 className="mt-4 text-sm font-semibold text-fg">Tools (read-only)</h3>
            <p className="mt-1 text-sm text-fg-muted">{def.tools.length ? def.tools.map((t) => <code key={t} className="mr-2 inline-block">{t}</code>) : def.mode === "vision" ? "None: one structured model call with the images." : "None."}</p>
            <h3 className="mt-4 text-sm font-semibold text-fg">Skills</h3>
            {def.skills && !def.skills.error ? (
              <ul className="mt-1 space-y-1 text-sm">
                {def.skills.skills.map((k) => (
                  <li key={k.name}>
                    <Link className="font-medium text-fg hover:underline" href={`/admin/automation/skills/registry/${k.name}`}>{k.name}</Link>
                    <span className="text-fg-subtle"> {k.version ? `v${k.version}` : ""} · {k.source === "override" ? `assigned in the admin${k.override?.updated_by ? ` by ${k.override.updated_by}` : ""}` : "skill_assignments.yaml"}</span>
                  </li>
                ))}
                {def.skills.removed.map((k) => <li key={k.name} className="text-fg-subtle"><s>{k.name}</s> taken away in the admin{k.override.updated_by ? ` by ${k.override.updated_by}` : ""}</li>)}
                <li className="text-xs text-fg-subtle">{def.skills.skills.length} of at most {def.skills.limits.skills} skills · {def.skills.chars.toLocaleString("en")} of {def.skills.limits.chars.toLocaleString("en")} characters</li>
              </ul>
            ) : (
              <p className="mt-1 text-sm text-fg-muted">Unavailable{def.skills?.error ? ` (${def.skills.error})` : ""}.</p>
            )}
          </Card>
          <Card>
            <h2 className="text-sm font-semibold text-fg">Configuration</h2>
            <dl className="mt-2 space-y-2 text-sm">
              <div><dt className="text-xs text-fg-subtle">Model</dt><dd className="text-fg [overflow-wrap:anywhere]">{def.model_alias} <span className="text-fg-subtle">(tier {def.tier}, from {def.alias_source})</span></dd></div>
              <div><dt className="text-xs text-fg-subtle">Runs as</dt><dd className="text-fg">{def.mode === "vision" ? "One vision call" : "A CrewAI agent on one task"}</dd></div>
              <div><dt className="text-xs text-fg-subtle">Time limit · retries</dt><dd className="text-fg">{def.timeout_s} s · {def.retries}</dd></div>
              <div><dt className="text-xs text-fg-subtle">Output tokens</dt><dd className="text-fg">{def.max_tokens.toLocaleString("en")}</dd></div>
              <div><dt className="text-xs text-fg-subtle">Input · output</dt><dd className="text-fg"><code>{def.input_model}</code> → <code>{def.output_model}</code></dd></div>
              <div><dt className="text-xs text-fg-subtle">Prompt version</dt><dd className="text-fg"><code>{def.prompt_version}</code></dd></div>
            </dl>
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-fg-muted hover:text-fg">Input schema</summary>
              <pre className="mt-2 max-h-80 overflow-auto rounded-lg border border-line bg-surface-muted p-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{JSON.stringify(def.input_schema, null, 2)}</pre>
            </details>
            <p className="mt-3 text-xs text-fg-subtle">Changed in code or the deployment&apos;s settings, not here.</p>
          </Card>
        </div>
      )}
      <section aria-labelledby="exec-h">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="exec-h" className="text-base font-semibold text-fg">Executions</h2>
          {s && <p className="text-sm text-fg-muted">Last {DAYS} days: {s.executions} · {s.failed + s.budget} failed ({percent(s.failed + s.budget, s.executions)}) · {formatTokens(s.totalTokens)} tokens · {formatUsd(s.costUsd)}{s.topErrors.length ? ` · most common: ${s.topErrors.map((e) => `${e.code} ×${e.count}`).join(", ")}` : ""}</p>}
        </div>
        <nav aria-label="Filter executions" className="mb-3 flex gap-2 text-sm">
          <Link href={href(1, false)} aria-current={!onlyErrors ? "page" : undefined} className={`rounded-full border px-3 py-1 ${!onlyErrors ? "border-accent text-fg" : "border-line text-fg-muted hover:text-fg"}`}>All</Link>
          <Link href={href(1, true)} aria-current={onlyErrors ? "page" : undefined} className={`rounded-full border px-3 py-1 ${onlyErrors ? "border-accent text-fg" : "border-line text-fg-muted hover:text-fg"}`}>Errors only</Link>
        </nav>
        {!ready ? (
          <p className="text-sm text-fg-muted">Execution history appears once database migration 0080 is applied.</p>
        ) : list.length === 0 ? (
          <p className="rounded-lg border border-line bg-surface-muted p-4 text-sm text-fg-muted">{onlyErrors ? "No failed executions." : "This agent has not run yet."}</p>
        ) : (
          <Table head={<tr><th className={th}>Started</th><th className={th}>Status</th><th className={th}>Workflow run</th><th className={th}>Model</th><th className={th}>Tokens · cost</th><th className={th}>Time</th><th className={th}>Error · skills · tools</th></tr>}>
            {list.map((e) => (
              <tr key={e.executionId}>
                <td className={td}><Ago iso={e.startedAt} /></td>
                <td className={`${td} whitespace-nowrap ${e.status === "completed" ? "text-fg" : "text-danger"}`}>{STATUS_TEXT[e.status] ?? e.status}{e.attempts > 1 ? <span className="text-fg-subtle"> · {e.attempts} attempts</span> : null}</td>
                <td className={td}>{e.runId ? <Link className="hover:underline" href={`/admin/crewai/runs/${e.runId}`}>{e.flow ? flowLabel(e.flow) : "run"} #{e.runNumber ?? "?"}</Link> : <span className="text-fg-subtle">outside a run</span>}</td>
                <td className={`${td} min-w-40 [overflow-wrap:anywhere]`}>{e.models.join(", ") || e.modelAlias}</td>
                <td className={`${td} whitespace-nowrap tabular-nums`}>{formatTokens(e.totalTokens)} · {formatUsd(e.costUsd)}</td>
                <td className={`${td} whitespace-nowrap tabular-nums`}>{formatDuration(e.durationMs)}</td>
                <td className={`${td} min-w-64 max-w-md text-xs [overflow-wrap:anywhere]`}>
                  {e.errorCode && <p className="text-danger"><code>{e.errorCode}</code>{e.errorMessage ? `: ${e.errorMessage}` : ""}</p>}
                  {e.skills.length > 0 && <p className="text-fg-muted">Skills: {e.skills.join(", ")}</p>}
                  {e.toolCalls.length > 0 && <p className="text-fg-subtle">Tools: {e.toolCalls.join(" → ")}</p>}
                </td>
              </tr>
            ))}
          </Table>
        )}
        {(page > 1 || more) && (
          <nav aria-label="Pages" className="mt-3 flex justify-between text-sm">
            {page > 1 ? <Link className="font-medium text-fg-muted hover:text-fg hover:underline" href={href(page - 1)}>← Newer</Link> : <span />}
            {more ? <Link className="font-medium text-fg-muted hover:text-fg hover:underline" href={href(page + 1)}>Older →</Link> : <span />}
          </nav>
        )}
      </section>
    </>
  );
}
