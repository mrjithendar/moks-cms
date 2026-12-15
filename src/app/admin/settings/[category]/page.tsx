import type { Metadata } from "next";
import { SettingsCategoryView, settingsPageTitle } from "../category-view";

export const dynamic = "force-dynamic";

type Params = Promise<{ category: string }>;
type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  return { title: settingsPageTitle((await params).category) };
}

/**
 * Admin settings → <category> (D-169, owner brief 2026-12-04: "Admin Settings: unified vertical navigation, no nested
 * horizontal tabs"): one workspace, the categories as a vertical list of groups (lib/settings-areas.ts) and the open
 * category's sections drawn one after the other, each its own server render that loads its own data and saves on its
 * own (app/admin/settings/sections). Integrations is a compact directory whose rows open their own form in place.
 * Admins only, as every settings page was.
 *
 * Addresses: `/admin/settings/<category>` opens a category; `?section=<id>` (what settingsHref() and every form's
 * redirect use) scrolls to that section (Integrations: opens it under its row) and shows a saved form's message
 * (`?ok=` / `?error=`) there. A section asked under another category, or on one of the category's pages of their own
 * (`[part]`, D-317), is sent to its own address with the query kept; an old category address (CATEGORY_ALIASES) to its
 * new one; the content categories to Editorial → Settings (D-164); any other category to General. `?q=` fills the
 * navigation's search. What is drawn is in ../category-view.tsx, shared with the pages of their own.
 *
 * The SEO agent's sections are listed only while the agent is set up (lib/modules.ts); a group says how many of its
 * settings wait for it, and an Integrations section that belongs to it says how to set it up.
 */
export default async function SettingsCategoryPage({ params, searchParams }: { params: Params; searchParams: Query }) {
  const [{ category }, raw] = await Promise.all([params, searchParams]);
  return SettingsCategoryView({ id: category, raw });
}
