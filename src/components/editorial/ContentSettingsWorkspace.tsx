import type { ReactNode } from "react";
import { AdminHeader } from "@/components/admin/ui";
import { CONTENT_SETTINGS_GROUPS, CONTENT_SETTINGS_PARTS, contentSectionAnchor, contentSettingsGroup, contentSettingsGroupHref, type ContentSettingsGroupId } from "@/lib/content-settings";
import { CalendarViews } from "./CalendarViews";
import { ContentSettingsLayout } from "./ContentSettingsNav";

/**
 * The frame of every page of Editorial calendar → Settings (D-166): the calendar's tabs with Settings open, the
 * vertical navigation of lib/content-settings.ts, and the open group's heading above its content. Used by
 * /admin/calendar/settings (the settings groups) and by the pages of Content sources, Content topics and Profiles &
 * playground, which keep their own addresses.
 *
 * `sections`: the open group's sections, listed under it in the navigation as links to where each is drawn.
 * `description` replaces the group's own (lib/content-settings.ts) where a page says more. `header={false}` leaves out
 * the group's heading, for a group whose one section draws its own (the same title twice otherwise).
 */
export function ContentSettingsWorkspace({
  current,
  sections = [],
  section,
  description,
  actions,
  header = true,
  children,
}: {
  current: ContentSettingsGroupId;
  sections?: readonly { id: string; label: string }[];
  section?: string;
  description?: ReactNode;
  actions?: ReactNode;
  header?: boolean;
  children: ReactNode;
}) {
  const group = contentSettingsGroup(current)!;
  return (
    <>
      <AdminHeader title="Content settings" description="Everything the editorial calendar and its content work from, in one place: the editorial workflow from topic discovery to promotion, content defaults, sources, topics and profiles." />
      <CalendarViews current="settings" />
      <ContentSettingsLayout
        parts={CONTENT_SETTINGS_PARTS}
        groups={CONTENT_SETTINGS_GROUPS.map((g) => ({ id: g.id, label: g.label, icon: g.icon, part: g.part, href: contentSettingsGroupHref(g) }))}
        current={current}
        sections={sections.map((s) => ({ id: s.id, label: s.label, anchor: contentSectionAnchor(s.id) }))}
        section={section}
      >
        {header && (
          <div className="mb-6 flex flex-wrap items-start justify-between gap-x-4 gap-y-3 border-b border-line pb-5">
            <div className="min-w-0 flex-1 basis-72">
              <h2 className="text-xl font-semibold tracking-tight text-fg [overflow-wrap:anywhere]">{group.label}</h2>
              <p className="mt-1 max-w-3xl text-sm leading-6 text-fg-muted">{description ?? group.description}</p>
            </div>
            {actions && <div className="flex min-w-0 flex-wrap gap-2">{actions}</div>}
          </div>
        )}
        {children}
      </ContentSettingsLayout>
    </>
  );
}
