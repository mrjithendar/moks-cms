import type { Metadata } from "next";
import { SettingsCategoryView, settingsPageTitle } from "../../category-view";

export const dynamic = "force-dynamic";

type Params = Promise<{ category: string; part: string }>;
type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { category, part } = await params;
  return { title: settingsPageTitle(category, part) };
}

/**
 * Admin settings → <category> → <part> (D-317): one page of its own inside a category (lib/settings-areas.ts
 * SETTINGS_PARTS), drawn like the category's page with only that part's sections: AI & SEO's SEO rules, Search engines
 * and ML & retrieval, the sub-items of AI & automation → AI settings. `?section=<id>` scrolls to a section here; one
 * that is on another page is sent there with the query kept, and an unknown part opens the category.
 */
export default async function SettingsPartPage({ params, searchParams }: { params: Params; searchParams: Query }) {
  const [{ category, part }, raw] = await Promise.all([params, searchParams]);
  return SettingsCategoryView({ id: category, partId: part, raw });
}
