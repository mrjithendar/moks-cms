/**
 * The Overview group's sub-pages (D-320) and where their old addresses go.
 *
 * - Dashboard → Search & traffic (`/admin/traffic`, admins): the Search Console / GA4 block that used to close the
 *   Dashboard. Its view controls kept the period in the Dashboard's address (`/admin?range=…&compare=1`); such an
 *   address now opens the new page with the same query.
 * - User manual (`/admin/user-manual`, the guides) → FAQs (`/admin/user-manual/faq`) and Settings reference
 *   (`/admin/user-manual/settings-reference`, admins). The manual's home chose these with `?kind=faq|settings`; such an
 *   address opens the sub-page with the rest of its query (search and category).
 *
 * Pure: the pages, the menu tests and the guide tests import it.
 */

import { keepQuery } from "./legacy-ai-addresses";

export const TRAFFIC_PATH = "/admin/traffic";
export const MANUAL_FAQ_PATH = "/admin/user-manual/faq";
export const MANUAL_SETTINGS_PATH = "/admin/user-manual/settings-reference";

/** The query keys of the Search & traffic view (components/seo/SeoShell.tsx SeoViewControls, lib/seo-intel/queries.ts parseFilters). */
export const TRAFFIC_KEYS = ["range", "start", "end", "compare"] as const;

type Raw = Record<string, string | string[] | undefined>;

/** `/admin?range=…` (the Dashboard with Search & traffic's keys) → `/admin/traffic` with the same query; otherwise null. */
export function dashboardTrafficAddress(raw: Raw): string | null {
  return TRAFFIC_KEYS.some((k) => raw[k] !== undefined) ? keepQuery(TRAFFIC_PATH, raw) : null;
}

/**
 * `/admin/user-manual?kind=faq|settings` → that sub-page, keeping the other keys (`q`, `area`); otherwise null
 * (`?kind=guide` and `?kind=all` stay on the manual's home, which shows the guides).
 */
export function manualKindAddress(raw: Raw): string | null {
  const kind = Array.isArray(raw.kind) ? raw.kind[0] : raw.kind;
  const to = kind === "faq" ? MANUAL_FAQ_PATH : kind === "settings" ? MANUAL_SETTINGS_PATH : null;
  return to && keepQuery(to, { ...raw, kind: undefined });
}
