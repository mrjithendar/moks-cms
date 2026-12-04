import Link from "next/link";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { Flash } from "@/components/admin/Flash";
import { Card } from "@/components/admin/ui";
import { buttonClass } from "@/components/ui/form";
import { ScrollToSection } from "@/components/editorial/ContentSettingsNav";
import { ContentSettingsWorkspace } from "@/components/editorial/ContentSettingsWorkspace";
import { CONTENT_SETTINGS_GROUPS, contentSectionAnchor, contentSettingsGroup, contentSettingsGroupHref, DEFAULT_CONTENT_SETTINGS_GROUP, groupOfSection, sectionsOfGroup } from "@/lib/content-settings";
import { moduleState } from "@/lib/modules";
import { sectionVisible, settingsHref, settingsKeptInCalendar, settingsSection, type SettingsSectionDef } from "@/lib/settings-areas";
import { SECTION_RENDERS } from "@/app/admin/settings/sections";
import { IntegrationReferences } from "@/app/admin/settings/sections/integration-directory";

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
  const shown = await listed(all.filter((s) => sectionVisible(s, visibility)));
  // Each section loads its own data and saves on its own; they are drawn side by side in the order of the registry.
  const panels = await Promise.all(shown.map((s) => SECTION_RENDERS[s.id]!.render(query)));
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
        {hidden > 0 && !visibility.seoAgent && (
          <Card>
            <p className="text-sm text-fg-muted">
              {shown.length === 0 ? "Every setting of this group belongs to the SEO agent, which is not set up." : `${hidden} more setting${hidden === 1 ? "" : "s"} of this group belong${hidden === 1 ? "s" : ""} to the SEO agent, which is not set up.`}{" "}
              {agent?.reason}
            </p>
            <Link href={settingsHref("seo-agent")} className={`${buttonClass("primary", "sm")} mt-3`}>
              Set up the SEO agent
            </Link>
          </Card>
        )}
        {shown.map((s, i) => (
          <SectionBlock key={s.id} section={s} first={i === 0} heading={!single} flash={s.id === flashHere ? <Flash ok={query.ok} error={query.error} /> : null}>
            {panels[i] ?? (
              <Card>
                <p className="text-sm text-fg-muted">Nothing to set here.</p>
              </Card>
            )}
          </SectionBlock>
        ))}
      </div>
      <ScrollToSection anchor={flashHere ? contentSectionAnchor(flashHere) : null} />
    </ContentSettingsWorkspace>
  );
}

/** The group's sections that have something to do now (SectionImpl.available). */
async function listed(sections: SettingsSectionDef[]): Promise<SettingsSectionDef[]> {
  const ok = await Promise.all(sections.map((s) => SECTION_RENDERS[s.id]?.available?.().catch(() => true) ?? true));
  return sections.filter((_, i) => ok[i]);
}

/**
 * One section of the group: its heading (unless its render draws its own, or it is the group's only section), a saved
 * form's message, then its forms. A link to it lands just below the sticky header (the page's scroll-padding-top,
 * globals.css): the inline margin replaces the admin-wide anchor margin (`[data-admin-shell] …[id]`, which a utility
 * class cannot outrank), meant to also clear the Settings area's sticky section header that this page does not have.
 */
function SectionBlock({ section, first, heading, flash, children }: { section: SettingsSectionDef; first: boolean; heading: boolean; flash: ReactNode; children: ReactNode }) {
  const own = !heading || SECTION_RENDERS[section.id]?.ownHeading;
  return (
    <section id={contentSectionAnchor(section.id)} aria-label={section.label} style={{ scrollMarginTop: "1rem" }} className={`space-y-4 ${first ? "" : "border-t border-line pt-8"}`}>
      {!own && (
        <div className="min-w-0">
          <h3 className="text-lg font-semibold text-fg [overflow-wrap:anywhere]">{section.label}</h3>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-fg-muted">{section.description}</p>
        </div>
      )}
      {flash}
      {children}
    </section>
  );
}
