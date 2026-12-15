import Link from "@/components/admin/AdminLink";
import { AdminHeader } from "@/components/admin/ui";
import { Ago } from "@/components/crewai/Ago";
import { formatDuration, formatTokens, formatUsd, percent } from "@/lib/crewai/format";
import { agentStats, hasAgentExecutions, type AgentStats } from "@/lib/editorial/agents";
import { agentCatalogue, type AgentCatalogue, type AgentDefinition } from "@/lib/seo-agent/client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Agents" };

const DAYS = 30;

function Chip({ children, tone = "muted", title }: { children: React.ReactNode; tone?: "muted" | "accent" | "warn"; title?: string }) {
  const cls = tone === "accent" ? "border-accent/40 bg-accent/10 text-fg" : tone === "warn" ? "border-warning-line bg-warning-soft text-warning-strong" : "border-line bg-surface-muted text-fg-muted";
  return <span title={title} className={`inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-xs [overflow-wrap:anywhere] ${cls}`}>{children}</span>;
}

function AgentCard({ a, s }: { a: AgentDefinition; s: AgentStats | undefined }) {
  const id = `agent-${a.key}`;
  return (
    <li>
      <article aria-labelledby={id} className="h-full rounded-xl border border-line bg-surface p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 id={id} className="text-base font-semibold text-fg">
              <Link href={`/admin/crewai/agents/${a.ref}`} className="hover:underline">{a.name}</Link>
            </h3>
            <p className="font-mono text-xs text-fg-subtle [overflow-wrap:anywhere]">{a.ref}</p>
          </div>
          <Chip title={`Tier ${a.tier} → ${a.model_alias} (from ${a.alias_source})`}>{a.mode === "vision" ? "vision call" : "crew agent"} · {a.model_alias}</Chip>
        </div>
        <p className="mt-2 text-sm text-fg-muted">{a.goal}</p>
        <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Skills">
          {(a.skills?.skills ?? []).map((k) => (
            <Link key={k.name} href={`/admin/automation/skills/registry/${k.name}`}>
              <Chip tone={k.source === "override" ? "accent" : "muted"} title={k.source === "override" ? "Assigned in the admin" : "From skill_assignments.yaml"}>{k.name}{k.source === "override" ? " ·admin" : ""}</Chip>
            </Link>
          ))}
          {(a.skills?.removed ?? []).map((k) => <Chip key={k.name} tone="warn" title="Taken away in the admin">{k.name} · removed</Chip>)}
          {a.skills?.error && <Chip tone="warn">skills unavailable</Chip>}
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
          <div><dt className="text-xs text-fg-subtle">Executions, {DAYS} days</dt><dd className="text-fg tabular-nums">{s ? s.executions : 0}</dd></div>
          <div><dt className="text-xs text-fg-subtle">Failed</dt><dd className={`tabular-nums ${s && s.failed + s.budget ? "text-danger" : "text-fg"}`}>{s ? `${s.failed + s.budget} (${percent(s.failed + s.budget, s.executions)})` : "—"}</dd></div>
          <div><dt className="text-xs text-fg-subtle">Median time</dt><dd className="text-fg tabular-nums">{formatDuration(s?.medianMs)}</dd></div>
          <div><dt className="text-xs text-fg-subtle">Tokens</dt><dd className="text-fg tabular-nums">{formatTokens(s?.totalTokens ?? 0)}</dd></div>
          <div><dt className="text-xs text-fg-subtle">Cost</dt><dd className="text-fg tabular-nums">{formatUsd(s?.costUsd ?? 0)}</dd></div>
          <div><dt className="text-xs text-fg-subtle">Last run</dt><dd className="text-fg">{s?.lastAt ? <Ago iso={s.lastAt} /> : "Never"}</dd></div>
        </dl>
        {s?.lastError && (
          <p className="mt-3 rounded-lg border border-danger-line bg-danger-soft p-2 text-xs text-danger-strong [overflow-wrap:anywhere]">
            Last error {s.lastError.code ? <code>{s.lastError.code}</code> : null} <Ago iso={s.lastError.at} />{s.lastError.message ? `: ${s.lastError.message.slice(0, 200)}` : ""}
          </p>
        )}
      </article>
    </li>
  );
}

/**
 * AI & automation → Agents (D-183): the three logical crews and their seven agents as the code defines them (role,
 * goal, model tier and alias, tools, skills) with what they did in the last 30 days (executions, failures, tokens, cost),
 * from seo_agent_executions. An agent's definition is code; its skills are changed on the Skills page.
 */
export default async function AgentsPage() {
  const [catalogue, ready] = await Promise.all([
    agentCatalogue().then(
      (c): { c: AgentCatalogue | null; error: string | null } => ({ c, error: null }),
      (e: unknown) => ({ c: null, error: e instanceof Error ? e.message : "The SEO agent did not answer." }),
    ),
    hasAgentExecutions().catch(() => false),
  ]);
  const stats = ready ? await agentStats({ days: DAYS }) : new Map<string, AgentStats>();
  const totals = [...stats.values()].reduce((t, s) => ({ n: t.n + s.executions, f: t.f + s.failed + s.budget, usd: t.usd + s.costUsd, tok: t.tok + s.totalTokens }), { n: 0, f: 0, usd: 0, tok: 0 });
  return (
    <>
      <AdminHeader
        title="Agents"
        description={`The specialized agents the editorial workflows run, in three crews: what each one does, the model it uses, its read-only tools and skills, and how it did in the last ${DAYS} days. Open an agent for every execution, its errors, tokens and cost.`}
        actions={<Link href="/admin/automation/skills" className="text-sm font-medium text-fg-muted hover:text-fg hover:underline">Skills</Link>}
      />
      {!ready && (
        <p role="status" className="mb-6 rounded-lg border border-line bg-surface-muted p-3 text-sm text-fg-muted">
          Execution history appears once database migration 0080 is applied (the web app applies it when it starts) and the SEO agent has its grant (<code>seo-agent/scripts/db-role.sql</code>).
        </p>
      )}
      {ready && (
        <p className="mb-6 text-sm text-fg-muted">
          Last {DAYS} days: {totals.n} executions, {totals.f} failed, {formatTokens(totals.tok)} tokens, {formatUsd(totals.usd)}.
        </p>
      )}
      {!catalogue.c ? (
        <div role="status" className="rounded-lg border border-warning-line bg-warning-soft p-4 text-sm text-warning-strong">
          <p>The SEO agent did not answer ({catalogue.error}), so the agents&apos; definitions are unavailable.</p>
          {stats.size > 0 && (
            <ul className="mt-2 list-disc pl-5">
              {[...stats.values()].map((s) => (
                <li key={s.agentRef}>
                  <Link className="underline" href={`/admin/crewai/agents/${s.agentRef}`}>{s.agentRef}</Link>: {s.executions} executions, {s.failed + s.budget} failed, {formatUsd(s.costUsd)}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="space-y-8">
          {catalogue.c.crews.map((crew) => {
            const agents = crew.agents.map((ref) => catalogue.c!.agents.find((a) => a.ref === ref)).filter((a): a is AgentDefinition => Boolean(a));
            return (
              <section key={crew.key} aria-labelledby={`crew-${crew.key}`}>
                <h2 id={`crew-${crew.key}`} className="text-base font-semibold text-fg">{crew.name}</h2>
                <p className="mb-3 text-sm text-fg-muted">{crew.description}</p>
                <ul className="grid gap-3 lg:grid-cols-2">{agents.map((a) => <AgentCard key={a.ref} a={a} s={stats.get(a.ref)} />)}</ul>
              </section>
            );
          })}
          <p className="text-xs text-fg-subtle">
            An agent&apos;s role, tools and limits are code (seo-agent/app/agents/catalogue.py), changed by a reviewed pull request. Its model comes from the deployment&apos;s settings (CMS_MODEL_*, SEO_CREW_MODELS); its skills from skill_assignments.yaml and the Skills page.
          </p>
        </div>
      )}
    </>
  );
}
