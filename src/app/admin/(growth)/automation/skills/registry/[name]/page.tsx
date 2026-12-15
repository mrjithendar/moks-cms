import Link from "@/components/admin/AdminLink";
import { notFound } from "next/navigation";
import { AdminHeader, Card, Table, td, th } from "@/components/admin/ui";
import { Ago } from "@/components/crewai/Ago";
import { SkillActiveToggle, SkillAssignmentButtons, SkillPreviewTest } from "@/components/crewai/SkillRegistryControls";
import { flowLabel } from "@/lib/crewai/flows";
import { hasAgentExecutions, SKILL_NAME, skillUsage } from "@/lib/editorial/agents";
import { agentCatalogue, skillAudit, skillExecutions, skillRegistry, skillVersions, type AgentSkillSet } from "@/lib/seo-agent/client";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }) {
  return { title: `${(await params).name} · Skills` };
}

const AUDIT_TEXT: Record<string, string> = {
  activated: "Enabled",
  deactivated: "Disabled",
  assigned: "Assigned",
  unassigned: "Taken away",
  assignment_reset: "Reset to Git default",
  version_changed: "New version",
  registered: "Registered",
  integrity_failed: "Files changed after loading: refused",
};

type AgentState = "git" | "admin" | "removed" | "none";
function stateOf(view: AgentSkillSet | undefined, skill: string): AgentState {
  const has = view?.skills.find((s) => s.name === skill);
  if (has) return has.source === "override" ? "admin" : "git";
  return view?.removed.some((r) => r.name === skill) ? "removed" : "none";
}
const STATE_TEXT: Record<AgentState, string> = { git: "Assigned (skill_assignments.yaml)", admin: "Assigned in the admin", removed: "Taken away in the admin", none: "Not assigned" };

/**
 * One registry skill (D-177, D-183): what it is (version, files' hash, task kinds, what it requires), whether it is valid
 * and enabled, which agents get it and from where, where it was really used, which runs loaded or skipped it and why,
 * its versions and its audit trail. Enable or disable it, assign it to agents or reset them, preview it, and test it on
 * one agent. Since D-337 the six boxes are two sections, "This skill" (status, details, versions and audit folded) and
 * "Use and testing", so a phone scrolls past two cards, not six. Its text is package files in the SEO agent's image: changed only by a reviewed pull request.
 */
export default async function RegistrySkillPage({ params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  if (!SKILL_NAME.test(name)) notFound();
  const [reg, cat] = await Promise.all([skillRegistry().catch((e: unknown) => (e instanceof Error ? e : new Error(String(e)))), agentCatalogue().catch(() => null)]);
  if (reg instanceof Error) {
    return (
      <>
        <AdminHeader title={name} breadcrumbs={[{ href: "/admin/automation/skills", label: "Skills" }]} />
        <p role="alert" className="rounded-lg border border-warning-line bg-warning-soft p-4 text-sm text-warning-strong">The SEO agent did not answer ({reg.message}). Registry skills live in the agent; try again once it is up.</p>
      </>
    );
  }
  const skill = reg.skills.find((s) => s.name === name);
  if (!skill) notFound();
  const [versions, audit, executions, usage] = await Promise.all([
    skillVersions({ skill: name }).then((r) => r.items, () => []),
    skillAudit({ skill: name, limit: 50 }).then((r) => r.items, () => []),
    skillExecutions({ skill: name, limit: 50 }).then((r) => r.items, () => []),
    hasAgentExecutions().then((ok) => (ok ? skillUsage(name) : []), () => []),
  ]);
  const views = new Map((reg.agents ?? []).map((v) => [v.agent, v]));
  const agents = (cat?.agents ?? []).map((a) => ({ ref: a.ref, name: a.name, schema: a.input_schema }));
  const refs = agents.length ? agents.map((a) => a.ref) : [...views.keys()];
  const editable = reg.assignments_available !== false;
  const problems = skill.issues.filter((i) => i.severity === "error");
  return (
    <>
      <AdminHeader title={name} description={skill.description} breadcrumbs={[{ href: "/admin/automation/skills", label: "Skills" }]} />
      <section aria-labelledby="skill-h" className="mb-8">
        <h2 id="skill-h" className="mb-3 text-base font-semibold text-fg">This skill</h2>
        <Card className="divide-y divide-line !p-0">
          <div className="p-4 sm:p-5">
            <h3 className="text-sm font-semibold text-fg">Status</h3>
            <p className="mt-1 text-sm">
              <span className={skill.valid ? "text-fg" : "text-danger"}>{skill.valid ? "Valid" : "Not valid"}</span> ·{" "}
              <span className={skill.active ? "text-fg" : "text-warning-strong"}>{skill.active ? "Enabled" : "Disabled"}</span>
            </p>
            {skill.state && (skill.state.updated_by || skill.state.reason) && (
              <p className="mt-1 text-sm text-fg-muted">
                {skill.state.active ? "Enabled" : "Disabled"}{skill.state.updated_by ? ` by ${skill.state.updated_by}` : ""}{skill.state.updated_at ? <> · <Ago iso={skill.state.updated_at} /></> : null}{skill.state.reason ? `: ${skill.state.reason}` : ""}
              </p>
            )}
            {!reg.states_available && <p className="mt-2 text-sm text-warning-strong">The enabled states could not be read: runs leave registry skills out until they can.</p>}
            {problems.length > 0 && <ul className="mt-2 list-disc pl-5 text-sm text-danger">{problems.map((i) => <li key={i.code + i.message}>{i.message}</li>)}</ul>}
            {skill.issues.filter((i) => i.severity !== "error").map((i) => <p key={i.code + i.message} className="mt-1 text-sm text-warning-strong">{i.message}</p>)}
            <div className="mt-3"><SkillActiveToggle skill={name} active={skill.active} valid={skill.valid} /></div>
          </div>
          <div className="p-4 sm:p-5">
            <h3 className="text-sm font-semibold text-fg">Details</h3>
            <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              <div><dt className="text-xs text-fg-subtle">Version</dt><dd className="text-fg">{skill.version ?? "—"}</dd></div>
              <div><dt className="text-xs text-fg-subtle">Files (sha256)</dt><dd className="font-mono text-xs text-fg [overflow-wrap:anywhere]">{skill.sha256 ?? "—"}</dd></div>
              <div><dt className="text-xs text-fg-subtle">Used for</dt><dd className="text-fg">{skill.task_kinds.join(", ") || "every task"}</dd></div>
              <div><dt className="text-xs text-fg-subtle">Requires</dt><dd className="text-fg">{skill.requires.length ? skill.requires.map((r) => <Link key={r} className="mr-2 hover:underline" href={`/admin/automation/skills/registry/${r}`}>{r}</Link>) : "Nothing"}</dd></div>
              <div><dt className="text-xs text-fg-subtle">Size</dt><dd className="text-fg">{skill.chars.toLocaleString("en")} characters{skill.references.length ? ` · ${skill.references.length} reference file(s)` : ""}</dd></div>
              <div><dt className="text-xs text-fg-subtle">Owner</dt><dd className="text-fg">{skill.owner ?? "—"}</dd></div>
            </dl>
            <p className="mt-3 text-xs text-fg-subtle">
              The text is <code>seo-agent/app/data/skills/{name}/SKILL.md</code> in the agent&apos;s image, versioned and locked by hash. It is changed only by a reviewed pull request, never here.
            </p>
          </div>
          <details className="group p-4 sm:p-5">
            <summary className="flex min-h-8 cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-fg [&::-webkit-details-marker]:hidden">
              Versions ({versions.length}) and audit trail ({audit.length}) <span aria-hidden="true" className="text-fg-subtle transition-transform group-open:rotate-180">⌄</span>
            </summary>
            <div className="mt-3 grid gap-6 lg:grid-cols-2">
              <div>
                <h3 className="text-sm font-semibold text-fg">Versions</h3>
                {versions.length === 0 ? <p className="mt-2 text-sm text-fg-muted">None recorded yet.</p> : (
                  <ol className="mt-2 space-y-1 text-sm">{[...versions].reverse().map((v) => <li key={v.version}><span className="text-fg">v{v.version}</span> <span className="font-mono text-xs text-fg-subtle">{v.sha256.slice(0, 12)}</span> · <Ago iso={v.registered_at} /></li>)}</ol>
                )}
              </div>
              <div>
                <h3 className="text-sm font-semibold text-fg">Audit trail</h3>
                {audit.length === 0 ? <p className="mt-2 text-sm text-fg-muted">No changes yet.</p> : (
                  <ol className="mt-2 space-y-1.5 text-sm">
                    {audit.map((a, i) => (
                      <li key={a.id ?? i} className="[overflow-wrap:anywhere]">
                        <span className="text-fg">{AUDIT_TEXT[a.action] ?? a.action}</span>
                        {typeof a.detail?.agent === "string" ? <span className="text-fg-muted"> · {a.detail.agent}</span> : null}
                        <span className="text-fg-subtle"> · {a.actor} · <Ago iso={a.at} /></span>
                        {typeof a.detail?.reason === "string" ? <span className="block text-xs text-fg-muted">{a.detail.reason}</span> : null}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </div>
          </details>
        </Card>
      </section>

      <section aria-labelledby="agents-h" className="mb-8">
        <h2 id="agents-h" className="mb-1 text-base font-semibold text-fg">Agents</h2>
        <p className="mb-3 text-sm text-fg-muted">Changes made here win over skill_assignments.yaml and are audited; reset one to go back to the file. A skill that requires another needs it on the same agent, and an agent gets at most six skills.</p>
        {!editable && <p role="status" className="mb-3 text-sm text-warning-strong">The agent could not read the assignment changes: assignments cannot be changed until it can.</p>}
        <Table head={<tr><th className={th}>Agent</th><th className={th}>Gets this skill</th><th className={th}><span className="sr-only">Actions</span></th></tr>}>
          {refs.map((ref) => {
            const st = stateOf(views.get(ref), name);
            const label = agents.find((a) => a.ref === ref)?.name ?? ref;
            const ov = views.get(ref)?.skills.find((s) => s.name === name)?.override ?? views.get(ref)?.removed.find((r) => r.name === name)?.override;
            return (
              <tr key={ref}>
                <td className={td}><Link className="font-medium text-fg hover:underline" href={`/admin/crewai/agents/${ref}`}>{label}</Link><p className="font-mono text-xs text-fg-subtle">{ref}</p></td>
                <td className={td}>{STATE_TEXT[st]}{ov?.updated_by ? <span className="block text-xs text-fg-subtle">by {ov.updated_by}{ov.reason ? `: ${ov.reason}` : ""}</span> : null}</td>
                <td className={td}>{editable && <SkillAssignmentButtons skill={name} agent={ref} state={st} valid={skill.valid} />}</td>
              </tr>
            );
          })}
        </Table>
      </section>

      <section aria-labelledby="use-h" className="mb-8">
        <h2 id="use-h" className="mb-3 text-base font-semibold text-fg">Use and testing</h2>
        <Card className="divide-y divide-line !p-0">
          <div className="p-4 sm:p-5">
            <h3 className="text-sm font-semibold text-fg">Where it was used, last 30 days</h3>
            {usage.length === 0 ? (
              <p className="mt-2 text-sm text-fg-muted">No agent execution loaded it in the last 30 days.</p>
            ) : (
              <ul className="mt-2 space-y-1 text-sm">
                {usage.map((u) => (
                  <li key={`${u.flow}-${u.agentRef}`} className="[overflow-wrap:anywhere]">
                    <span className="text-fg">{u.flow ? flowLabel(u.flow) : "outside a workflow"}</span> · <Link className="hover:underline" href={`/admin/crewai/agents/${u.agentRef}`}>{u.agentRef}</Link>
                    <span className="text-fg-subtle"> · {u.executions} executions{u.failed ? `, ${u.failed} failed` : ""} · v{u.versions.join(", v")} · <Ago iso={u.lastAt} /></span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="p-4 sm:p-5">
            <h3 className="text-sm font-semibold text-fg">Preview and test</h3>
            <p className="mt-1 mb-4 text-sm text-fg-muted">Preview shows whether an agent gets this skill now, why, and the exact text it receives. A test run runs one agent once with it.</p>
            {agents.length ? <SkillPreviewTest skill={name} agents={agents} valid={skill.valid} /> : <p className="text-sm text-fg-muted">Needs the SEO agent&apos;s list of agents.</p>}
          </div>
        </Card>
      </section>

      <section aria-labelledby="exec-h" className="mb-8">
        <h2 id="exec-h" className="mb-3 text-base font-semibold text-fg">Recent runs</h2>
        {executions.length === 0 ? (
          <p className="rounded-lg border border-line bg-surface-muted p-4 text-sm text-fg-muted">No run has recorded this skill yet.</p>
        ) : (
          <Table head={<tr><th className={th}>When</th><th className={th}>Agent</th><th className={th}>Result</th><th className={th}>Version</th><th className={th}>Run</th></tr>}>
            {executions.map((x, i) => (
              <tr key={`${x.run_id}-${x.agent}-${i}`}>
                <td className={td}><Ago iso={x.at} /></td>
                <td className={td}>{x.crew}.{x.agent}</td>
                <td className={`${td} ${x.status === "failed" ? "text-danger" : x.status === "skipped" ? "text-warning-strong" : "text-fg"}`}>{x.status}{x.reason ? <span className="block text-xs text-fg-muted [overflow-wrap:anywhere]">{x.reason}</span> : null}</td>
                <td className={td}>{x.version ?? "—"}</td>
                <td className={td}>{/^[0-9a-f-]{36}$/.test(x.run_id) ? <Link className="hover:underline" href={`/admin/crewai/runs/${x.run_id}`}>open</Link> : x.run_id}{x.run_status ? <span className="text-fg-subtle"> · {x.run_status}</span> : null}</td>
              </tr>
            ))}
          </Table>
        )}
      </section>

    </>
  );
}
