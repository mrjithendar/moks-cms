import Link from "@/components/admin/AdminLink";
import { AdminHeader, Table, td, th } from "@/components/admin/ui";
import { skillRegistry, type SkillRegistryView } from "@/lib/seo-agent/client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Skills" };

/** The ten versioned skills that ship with the SEO agent (D-177), with their status and agents (D-183). */
function RegistrySkills({ reg }: { reg: SkillRegistryView | Error }) {
  if (reg instanceof Error) {
    return <p role="status" className="rounded-lg border border-warning-line bg-warning-soft p-3 text-sm text-warning-strong">The SEO agent did not answer ({reg.message}), so its versioned skills cannot be listed.</p>;
  }
  if (!reg.skills.length) return <p className="rounded-lg border border-line bg-surface-muted p-4 text-sm text-fg-muted">The SEO agent has no versioned skills.</p>;
  return (
    <>
      {!reg.valid && <p role="alert" className="mb-3 rounded-lg border border-danger-line bg-danger-soft p-3 text-sm text-danger-strong">The registry has problems: {reg.issues.filter((i) => i.severity === "error").map((i) => i.message).join(" · ")}</p>}
      <Table head={<tr><th className={th}>Skill</th><th className={th}>Version</th><th className={th}>Status</th><th className={th}>Agents</th><th className={th}>Used for</th></tr>}>
        {reg.skills.map((s) => {
          const on = (s.agents ?? []).filter((a) => a.assigned);
          const admin = (s.agents ?? []).filter((a) => a.source === "override").length;
          return (
            <tr key={s.name}>
              <td className={`${td} min-w-56`}>
                <Link className="font-medium text-fg hover:underline" href={`/admin/automation/skills/registry/${s.name}`}>{s.name}</Link>
                <p className="mt-0.5 line-clamp-2 text-xs text-fg-subtle">{s.description}</p>
              </td>
              <td className={`${td} whitespace-nowrap`}>{s.version ?? "—"}</td>
              <td className={`${td} whitespace-nowrap`}>
                <span className={s.valid ? (s.active ? "text-fg" : "text-warning-strong") : "text-danger"}>{!s.valid ? "Not valid" : s.active ? "Enabled" : "Disabled"}</span>
                {s.issues.length > 0 && <span className="block text-xs text-fg-subtle">{s.issues.length} problem(s)</span>}
              </td>
              <td className={`${td} min-w-48`}>
                {on.length ? on.map((a) => a.ref.split(".")[1]).join(", ") : "None"}
                {admin > 0 && <span className="block text-xs text-fg-subtle">{admin} changed in the admin</span>}
              </td>
              <td className={`${td} text-xs`}>{s.task_kinds.join(", ")}</td>
            </tr>
          );
        })}
      </Table>
    </>
  );
}

/**
 * AI & automation → Skills: the versioned skills that ship with the SEO agent (D-177; enable, assign, preview and test
 * each on its own page, D-183). The guidance admins write for each crew agent (D-96) is its sub-item Your skills
 * (./custom, a section of this page until D-317).
 */
export default async function SkillsPage() {
  const reg = await skillRegistry().catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))));
  return (
    <>
      <AdminHeader
        title="Skills"
        description="What the SEO agent's agents know, as instructions in their prompts. Versioned skills ship with the agent and are reviewed like code: enable them, choose which agents get them, preview and test them here. Changes apply from the next run."
        actions={<Link href="/admin/automation/skills/custom" className="text-sm font-medium text-fg-muted hover:text-fg hover:underline">Your skills</Link>}
      />
      <section aria-labelledby="registry-h">
        <h2 id="registry-h" className="text-base font-semibold text-fg">Versioned skills</h2>
        <p className="mb-3 text-sm text-fg-muted">From <code>seo-agent/app/data/skills</code>, locked by hash. Open one to enable or disable it, change its agents, preview what an agent receives, or test it on one agent. Their text is never edited here.</p>
        <RegistrySkills reg={reg} />
      </section>
    </>
  );
}
