import type { ReactNode } from "react";
import { PagePicker } from "@/components/admin/PagePicker";
import { AdminHeader } from "@/components/admin/ui";
import { CONTENT_SETTINGS_GROUPS, contentSettingsGroupHref, type ContentSettingsGroup } from "@/lib/content-settings";
import { CALENDAR_SETTINGS_PATH } from "@/lib/settings-areas";
import { editorialTimeZone } from "@/lib/editorial/pipeline";

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { timeZone: editorialTimeZone(), day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

const AREAS = CONTENT_SETTINGS_GROUPS.map((g) => ({ id: g.id, label: g.label, href: contentSettingsGroupHref(g) }));

/**
 * The frame of every page of Editorial → Settings (D-211, replacing D-166's workspace with its own navigation): the
 * area's name and what it holds, when its settings were last changed and by whom (from the audit log, when its saves
 * are recorded there), one select of the ten areas (D-305: the menu's Editorial settings item has no sub-items), then
 * the area's content. `page`: a record page of the Library area (Content sources…), named under its area. `changed`: the area's
 * last recorded change (lib/editorial/settings-summaries.ts lastChangeOf), read by the page.
 */
export function SettingsAreaFrame({ area, page, description, actions, changed, children }: { area: ContentSettingsGroup; page?: string; description?: ReactNode; actions?: ReactNode; changed?: { actor: string; at: string } | null; children: ReactNode }) {
  return (
    <>
      <AdminHeader
        title={page ?? area.label}
        description={description ?? area.description}
        breadcrumbs={[{ href: "/admin/calendar", label: "Editorial" }, { href: CALENDAR_SETTINGS_PATH, label: "Settings" }, ...(page ? [{ href: contentSettingsGroupHref(area), label: area.label }] : [])]}
        actions={actions}
      />
      {changed && (
        <p className="-mt-4 mb-6 text-xs text-fg-subtle">
          Last changed by {changed.actor} on {when(changed.at)}
        </p>
      )}
      <PagePicker label="Settings area" options={AREAS} current={area.id} />
      {children}
    </>
  );
}
