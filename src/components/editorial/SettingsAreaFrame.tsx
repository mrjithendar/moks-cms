import type { ReactNode } from "react";
import { AdminHeader } from "@/components/admin/ui";
import { contentSettingsGroupHref, LIBRARY_PAGES, type ContentSettingsGroup } from "@/lib/content-settings";
import { CALENDAR_SETTINGS_PATH } from "@/lib/settings-areas";
import { editorialTimeZone } from "@/lib/editorial/pipeline";

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { timeZone: editorialTimeZone(), day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * The frame of every page of Editorial → Settings (D-211, replacing D-166's workspace with its own navigation): the
 * area's name and what it holds, when its settings were last changed and by whom (from the audit log, when its saves
 * are recorded there), then the area's content. Since D-310 (Editorial Settings is one page) only the record pages of the
 * Library area (Content sources, Topic categories, Writing & image profiles) use it, under Editorial Settings, with no
 * select of areas. `page`: a record page of the Library area (Content sources…); since D-319 each is a sub-entry of
 * Editorial settings in the menu, so its breadcrumbs are Editorial → Editorial Settings → the page itself. `pageHref`: the page's own address when its
 * label is not a Library page's (D-322: the writing and the image profiles, one page with `kind`). `changed`:
 * the area's last recorded change (lib/editorial/settings-summaries.ts lastChangeOf), read by the page.
 */
export function SettingsAreaFrame({ area, page, pageHref, description, actions, changed, children }: { area: ContentSettingsGroup; page?: string; pageHref?: string; description?: ReactNode; actions?: ReactNode; changed?: { actor: string; at: string } | null; children: ReactNode }) {
  return (
    <>
      <AdminHeader
        title={page ?? area.label}
        description={description ?? area.description}
        breadcrumbs={[
          { href: "/admin/calendar", label: "Editorial" },
          { href: CALENDAR_SETTINGS_PATH, label: "Editorial Settings" },
          ...(page ? [{ href: pageHref ?? LIBRARY_PAGES.find((p) => p.label === page)?.href ?? contentSettingsGroupHref(area), label: page }] : []),
        ]}
        actions={actions}
      />
      {changed && (
        <p className="-mt-4 mb-6 text-xs text-fg-subtle">
          Last changed by {changed.actor} on {when(changed.at)}
        </p>
      )}
      {children}
    </>
  );
}
