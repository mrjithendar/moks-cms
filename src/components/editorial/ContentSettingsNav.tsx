"use client";

import type { ReactNode } from "react";
import type { MenuIconName } from "@/lib/admin-menu";
import { WorkspaceLayout } from "./WorkspaceNav";

export { ScrollToSection } from "./WorkspaceNav";

export type NavPart = { id: string; label: string };
export type NavGroup = { id: string; label: string; icon: MenuIconName; part: string; href: string };
export type NavSection = { id: string; label: string; anchor: string };

/**
 * Editorial calendar → Settings (D-166): the workspace navigation (components/editorial/WorkspaceNav.tsx) with the
 * groups of lib/content-settings.ts; the open group lists its sections underneath, as links to where each is drawn on
 * the page. Its forms report unsaved changes, so leaving the group (or the section a link asked for) asks first.
 */
export function ContentSettingsLayout({ parts, groups, current, sections, section, children }: { parts: readonly NavPart[]; groups: readonly NavGroup[]; current: string; sections: readonly NavSection[]; section?: string; children: ReactNode }) {
  return (
    <WorkspaceLayout
      label="Content settings"
      parts={parts}
      items={groups}
      current={current}
      subs={sections.map((s) => ({ id: s.id, label: s.label, href: `#${s.anchor}`, current: s.id === section }))}
      unsaved
      boundaryKey={`${current}:${section ?? ""}`}
    >
      {children}
    </WorkspaceLayout>
  );
}
