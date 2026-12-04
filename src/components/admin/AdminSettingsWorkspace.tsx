import Link from "next/link";
import type { ReactNode } from "react";
import { OldTabLinks } from "@/components/admin/OldTabLinks";
import { WorkspaceLayout, type SearchEntry, type WorkspaceSub } from "@/components/editorial/WorkspaceNav";
import { AdminHeader } from "@/components/admin/ui";
import { CALENDAR_SETTINGS_PATH, SETTINGS_GROUPS, settingsCategoryHref, type SettingsCategory } from "@/lib/settings-areas";

/**
 * The frame of every page of Admin settings (D-169): the vertical navigation of its categories under their headings
 * (lib/settings-areas.ts SETTINGS_GROUPS), with a search over every section, and the open category's heading above its
 * content. Drawn by app/admin/settings/[category]/page.tsx. The navigation is the workspaces' one
 * (components/editorial/WorkspaceNav.tsx), which Editorial calendar → Settings and → SEO use with their own items; the
 * workspaces are separate, and this one only points to the calendar's settings.
 *
 * `categories`: the ones to list (visible, in order); `sections`: the open category's sections, listed under it in the
 * navigation as links to where each is drawn. `header={false}` leaves out the category's heading, for a category whose
 * one section draws its own under the same name (the same title twice otherwise).
 */
export function AdminSettingsWorkspace({
  categories,
  current,
  sections,
  section,
  search,
  fields,
  query,
  header = true,
  children,
}: {
  categories: readonly SettingsCategory[];
  current: SettingsCategory;
  sections: readonly WorkspaceSub[];
  section?: string;
  search: readonly SearchEntry[];
  fields: Record<string, string[]>;
  query?: string;
  header?: boolean;
  children: ReactNode;
}) {
  const parts = SETTINGS_GROUPS.filter((p) => categories.some((c) => c.group === p.id)).map((p) => ({ id: p.id, label: p.label }));
  return (
    <>
      <AdminHeader title="Settings" description="How the site and the admin are run. Each setting saves on its own and applies at once; the site's design goes live when it is published in Appearance. Content settings are in the Editorial calendar." />
      <WorkspaceLayout
        label="Admin settings"
        parts={parts}
        items={categories.map((c) => ({ id: c.id, label: c.label, icon: c.icon, part: c.group, href: settingsCategoryHref(c.id) }))}
        current={current.id}
        subs={sections}
        unsaved
        boundaryKey={`${current.id}:${section ?? ""}`}
        search={{ entries: search, fields, initialQuery: query }}
        footer={
          <>
            Content settings (the editorial workflow, content types, comments and titles) are in{" "}
            <Link href={CALENDAR_SETTINGS_PATH} className="link">
              Editorial calendar → Settings
            </Link>
            .
          </>
        }
      >
        {header && (
          <div className="mb-6 border-b border-line pb-5">
            <h2 className="text-xl font-semibold tracking-tight text-fg [overflow-wrap:anywhere]">{current.label}</h2>
            <p className="mt-1 max-w-3xl text-sm leading-6 text-fg-muted">{current.description}</p>
          </div>
        )}
        {children}
        <OldTabLinks />
      </WorkspaceLayout>
    </>
  );
}
