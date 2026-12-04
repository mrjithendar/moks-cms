import { redirect } from "next/navigation";
import { Flash } from "@/components/admin/Flash";
import { AdminHeader, Card } from "@/components/admin/ui";
import { CalendarViews } from "@/components/editorial/CalendarViews";
import { TabRow } from "@/components/editorial/TabRow";
import { moduleState } from "@/lib/modules";
import { sectionsOf, settingsCategory, settingsHref, settingsKeptInCalendar, settingsSection, SETTINGS_SUBGROUPS, type SettingsSectionDef } from "@/lib/settings-areas";
import { SECTION_RENDERS } from "@/app/admin/settings/sections";
import { IntegrationReferences } from "@/app/admin/settings/sections/integration-directory";

export const metadata = { title: "Content settings" };
export const dynamic = "force-dynamic";

const PATH = "/admin/calendar/settings";
type Group = { id: string; label: string; sections: SettingsSectionDef[] };

/**
 * Editorial calendar → Settings → Content settings (owner, 2026-12-04: "inside settings everything should be tabbed").
 * A tab per group of the Editorial calendar category (Topic discovery … Reports & history), then Content & publishing;
 * inside a group, a tab per section, one form at a time. Since D-164 this is the only home of those two categories:
 * settingsHref() and their old addresses (/admin/settings/editorial|content) open this page, and every form saves
 * back here. The forms are the Settings registry's (app/admin/settings/sections), so a setting is still defined once
 * (D-106); `?section=<id>` opens that section's tab. A section of another category opens in Settings.
 */
export default async function CalendarSettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const query: Record<string, string | undefined> = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));

  const agent = await moduleState("seo-agent").catch(() => null);
  const visibility = { seoAgent: Boolean(agent?.installed) };
  const listed = async (sections: SettingsSectionDef[]) => {
    const ok = await Promise.all(sections.map((s) => SECTION_RENDERS[s.id]?.available?.().catch(() => true) ?? true));
    return sections.filter((_, i) => ok[i]);
  };
  const [editorial, content] = await Promise.all([listed(sectionsOf("editorial", visibility)), listed(sectionsOf("content", visibility))]);
  const groups: Group[] = [
    ...SETTINGS_SUBGROUPS.editorial.map((g) => ({ id: g.id, label: g.label, sections: editorial.filter((s) => s.subgroup === g.id) })),
    { id: "content", label: settingsCategory("content")!.label, sections: content },
  ].filter((g) => g.sections.length > 0);

  const asked = query.section ? settingsSection(query.section) : undefined;
  if (asked && !settingsKeptInCalendar(asked.category)) redirect(settingsHref(asked.id));
  const group = groups.find((g) => g.sections.some((s) => s.id === asked?.id)) ?? groups.find((g) => g.id === query.tab) ?? groups[0]!;
  const section = group.sections.find((s) => s.id === asked?.id) ?? group.sections[0]!;
  const panel = await SECTION_RENDERS[section.id]!.render(query);

  return (
    <>
      <AdminHeader title="Content settings" description="What the editorial calendar and its content pages work from: the editorial workflow, from topic discovery to promotion, and content types, comments and title and meta templates. Every content setting is here, and only here." />
      <CalendarViews current="settings" sub="settings" />
      <TabRow label="Content settings groups" variant="secondary" current={group.id} tabs={groups.map((g) => ({ id: g.id, label: g.label, href: `${PATH}?tab=${g.id}` }))} />
      {group.sections.length > 1 && (
        <TabRow label={`${group.label} settings`} variant="pill" current={section.id} tabs={group.sections.map((s) => ({ id: s.id, label: s.label, href: `${PATH}?section=${encodeURIComponent(s.id)}` }))} className="mb-3" />
      )}
      <Flash ok={query.ok} error={query.error} />
      <div className="mb-3 min-w-0">
        <h2 className="text-base font-semibold text-fg">{section.label}</h2>
        <p className="mt-0.5 text-sm text-fg-muted">{section.description}</p>
      </div>
      {await IntegrationReferences({ category: section.category })}
      {panel ?? (
        <Card>
          <p className="text-sm text-fg-muted">Nothing to set here.</p>
        </Card>
      )}
    </>
  );
}
