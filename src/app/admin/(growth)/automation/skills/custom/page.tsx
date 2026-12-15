import Link from "@/components/admin/AdminLink";
import { AdminHeader } from "@/components/admin/ui";
import { SkillsManager } from "@/components/seo/SkillsManager";
import { CREW_AGENTS, CREWS, LIMITS, listSkills, SKILL_TAGS, specCrewAgents } from "@/lib/seo-agent/skills";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your skills" };

/**
 * AI & automation → Skills → Your skills (D-317; a section of Skills until then): the guidance admins write for each crew
 * agent (D-96), the defaults that ship with the site and their own. Crews made in the admin or in crewconfig (spec crews)
 * are listed after the crews defined in code, by their key.
 */
export default async function YourSkillsPage() {
  const [skills, spec] = await Promise.all([listSkills(), specCrewAgents()]);
  const crews = [...Object.entries(CREWS).map(([id, label]) => ({ id, label })), ...spec.map((c) => ({ id: c.crew, label: `${c.label} (made in the admin)` }))];
  const agents = [...CREW_AGENTS, ...spec.flatMap((c) => c.agents.map((a) => ({ key: a.key, crew: c.crew, label: a.label })))];
  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-3 text-sm text-fg-muted">
        <Link href="/admin/automation/skills" className="hover:underline">Skills</Link>
      </nav>
      <AdminHeader
        title="Your skills"
        description="Writing and checking guidance the crews load into each agent's instructions. Default skills ship with the site: edit, disable or reset them. Add your own for any agent. Tags choose when a skill applies, from the signals each run already has (the ML intent model and query clusters, Search Console, Google Analytics, the news classifier); a skill without tags applies to every run of its agents. Changes apply from the next run."
      />
      <SkillsManager skills={skills} crews={crews} agents={agents} tags={SKILL_TAGS} limits={LIMITS} />
    </>
  );
}
