import Link from "@/components/admin/AdminLink";
import type { ReactNode } from "react";
import { OldTabLinks } from "@/components/admin/OldTabLinks";
import { WorkspaceLayout, type SearchEntry, type WorkspaceSub } from "@/components/editorial/WorkspaceNav";
import { AdminHeader } from "@/components/admin/ui";
import { CALENDAR_SETTINGS_PATH, SETTINGS_GROUPS, settingsCategoryHref, type SettingsCategory, type SettingsPart } from "@/lib/settings-areas";

/**
 * The frame of every page of Admin settings (D-169): the vertical navigation of its categories under their headings
 * (lib/settings-areas.ts SETTINGS_GROUPS), with a search over every section, and the open category's heading above its
 * content. Drawn by app/admin/settings/[category]/page.tsx. The navigation is the workspaces' one
 * (components/editorial/WorkspaceNav.tsx), which Editorial → Settings and → SEO use with their own items; the
 * workspaces are separate, and this one only points to the calendar's settings.
 *
 * `categories`: the ones to list (visible, in order); `sections`: the open category's sections, listed under it in the
 * navigation as links to where each is drawn. The page's header is the open category's name and description (D-337);
 * `header={false}` keeps it "Settings", for a category whose one section draws its own heading under the same name (the
 * same title twice otherwise). `part`: the category's page of its own that is open (D-317), whose name and description
 * are the header then, under a link to the category.
 */
export function AdminSettingsWorkspace({
  categories,
  current,
  part,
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
  part?: SettingsPart;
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
      {/* One header (D-337): the open category's (or page's) name and what it holds, with how Settings works folded under
          it; before, "Settings", the picker box and the category's own heading were three headers stacked on a phone. */}
      <AdminHeader
        title={header ? (part ?? current).label : "Settings"}
        description={header ? (part ?? current).description : undefined}
        breadcrumbs={part ? [{ href: settingsCategoryHref(current.id), label: current.label }] : undefined}
        about={<p>How the site and the admin are run. Each setting saves on its own and applies at once; the site&apos;s design goes live when it is published in Appearance. Content settings are in the Editorial calendar.</p>}
      />
      <WorkspaceLayout
        label="Admin settings"
        parts={parts}
        items={categories.map((c) => ({ id: c.id, label: c.label, icon: c.icon, part: c.group, href: settingsCategoryHref(c.id) }))}
        current={current.id}
        subs={sections}
        unsaved
        boundaryKey={`${current.id}${part ? `/${part.id}` : ""}:${section ?? ""}`}
        search={{ entries: search, fields, initialQuery: query }}
        footer={
          <>
            Editorial settings (the editorial workflow, content types, comments and titles) are in{" "}
            <Link href={CALENDAR_SETTINGS_PATH} className="link">
              Editorial → Settings
            </Link>
            .
          </>
        }
      >
        {children}
        <OldTabLinks />
      </WorkspaceLayout>
    </>
  );
}
