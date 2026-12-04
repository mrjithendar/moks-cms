import { redirect } from "next/navigation";
import { Flash } from "@/components/admin/Flash";
import { ScrollToSection } from "@/components/editorial/ContentSettingsNav";
import { ContentSettingsWorkspace } from "@/components/editorial/ContentSettingsWorkspace";
import { CONTENT_SETTINGS_GROUPS, contentSectionAnchor, contentSettingsGroup, contentSettingsGroupHref, DEFAULT_CONTENT_SETTINGS_GROUP, groupOfSection, sectionsOfGroup } from "@/lib/content-settings";
import { moduleState } from "@/lib/modules";
import { sectionVisible, settingsHref, settingsKeptInCalendar, settingsSection } from "@/lib/settings-areas";
import { SECTION_RENDERS } from "@/app/admin/settings/sections";
import { IntegrationReferences } from "@/app/admin/settings/sections/integration-directory";
import { AgentHiddenNotice, listedSections, StackedSections } from "@/app/admin/settings/stacked";

export const metadata = { title: "Content settings" };
export const dynamic = "force-dynamic";

/**
 * Editorial calendar → Settings (D-166, replacing D-159's three rows of tabs): one group of content settings at a
 * time, chosen in the vertical navigation (lib/content-settings.ts), with all of the group's sections drawn one after
 * the other. The Editorial calendar and Content & publishing settings live only here (D-164): settingsHref() and their
 * old addresses open this page, and every form saves back here.
 *
 * Addresses: `?group=<id>` opens a group (`?tab=<id>`, the D-159 address, still does); `?section=<id>` opens the group
 * holding that section and scrolls to it, and is where a saved form's message (`?ok=` / `?error=`) is shown. A section
 * of another category opens in Settings; a group that is a page of its own (Content sources…) opens that page.
 */
export default async function CalendarSettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const query: Record<string, string | undefined> = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));

  const asked = query.section ? settingsSection(query.section) : undefined;
  if (asked && !settingsKeptInCalendar(asked.category)) redirect(settingsHref(asked.id));
  const named = (asked && groupOfSection(asked.id)) ?? contentSettingsGroup(query.group ?? query.tab);
  if (named?.source.kind === "page") redirect(contentSettingsGroupHref(named));

  const agent = await moduleState("seo-agent").catch(() => null);
  const visibility = { seoAgent: Boolean(agent?.installed) };
  // Opened without a group: the first one with something to show (without the SEO agent, the first groups are its own).
  const group = named ?? CONTENT_SETTINGS_GROUPS.find((g) => sectionsOfGroup(g).some((s) => sectionVisible(s, visibility))) ?? DEFAULT_CONTENT_SETTINGS_GROUP;
  if (group.source.kind === "page") redirect(contentSettingsGroupHref(group));
  const all = sectionsOfGroup(group);
  const shown = await listedSections(all.filter((s) => sectionVisible(s, visibility)));
  const category = group.source.category;
  const flashHere = asked && shown.some((s) => s.id === asked.id) ? asked.id : null;
  const hidden = all.length - shown.length;
  // A group of one section: the group's heading stands for it, or, when the section draws its own, the section's does.
  const single = shown.length === 1;
  const singleOwn = single && Boolean(SECTION_RENDERS[shown[0]!.id]?.ownHeading);

  return (
    <ContentSettingsWorkspace current={group.id} sections={shown} section={flashHere ?? undefined} header={!singleOwn}>
      <div className="space-y-8">
        {await IntegrationReferences({ category })}
        {!flashHere && <Flash ok={query.ok} error={query.error} />}
        {hidden > 0 && !visibility.seoAgent && <AgentHiddenNotice shown={shown.length} hidden={hidden} reason={agent?.reason} />}
        {await StackedSections({ sections: shown, query, flashIn: flashHere, single })}
      </div>
      <ScrollToSection anchor={flashHere ? contentSectionAnchor(flashHere) : null} />
    </ContentSettingsWorkspace>
  );
}
