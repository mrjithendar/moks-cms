import type { Metadata } from "next";
import Link from "next/link";
import { SettingsDirectory } from "@/components/admin/SettingsDirectory";
import { AdminHeader, Card } from "@/components/admin/ui";
import { moduleState } from "@/lib/modules";
import { requireRole } from "@/lib/session";
import { CALENDAR_SETTINGS_PATH, settingsCategoryHref, settingsHref, visibleCategories } from "@/lib/settings-areas";
import { settingsReference } from "@/lib/user-guide-settings";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

/**
 * Admin → Settings: the site's settings in one place (owner, 2026-11-26), by category (lib/settings-areas.ts), with a
 * search. The content settings are the Editorial calendar's since 2026-12-04 (D-164) and are only linked from here. Until 2026-11-26 this address opened Appearance → General; General is the first category now and
 * links there.
 */
export default async function SettingsOverviewPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  await requireRole("admin");
  const [seoAgent, sp] = await Promise.all([moduleState("seo-agent").catch(() => null), searchParams]);
  const installed = Boolean(seoAgent?.installed);
  const categories = visibleCategories({ seoAgent: installed }).map((c) => ({
    id: c.id,
    label: c.label,
    description: c.description,
    group: c.group,
    icon: c.icon,
    href: settingsCategoryHref(c.id),
    sections: c.sections.map((s) => ({ ...s, href: settingsHref(s.id) })),
  }));
  return (
    <>
      <AdminHeader
        title="Settings"
        description="How the site and the admin are run, by category. Each section saves on its own and changes apply at once; the site's design and identity are edited in Appearance and go live when published. Connections to outside services and their credentials are all in Integrations."
      />
      <Card className="mb-6">
        <p className="text-sm text-fg-muted">
          Content settings (the editorial calendar&apos;s workflow, and content types, comments and title and meta templates) are in the Editorial calendar:{" "}
          <Link href={CALENDAR_SETTINGS_PATH} className="link">
            Calendar → Content settings
          </Link>
          .
        </p>
      </Card>
      {!installed && (
        <Card className="mb-6">
          <p className="text-sm text-fg-muted">
            The SEO agent is not set up, so its settings (topic discovery, AI drafts, agent limits, run history, Ask the Blog, MCP, the SEO analysis areas, the embeddings provider and the configuration repository) are not listed.{" "}
            <Link href={settingsHref("seo-agent")} className="link">
              Set up the SEO agent
            </Link>
          </p>
        </Card>
      )}
      <SettingsDirectory categories={categories} fields={fieldNames()} initialQuery={sp.q?.slice(0, 100) ?? ""} />
    </>
  );
}

/** The names of the fields in each section, from the user guide's settings reference, for the search. */
function fieldNames(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const g of settingsReference()) {
    const url = new URL(g.href, "http://x");
    const section = url.searchParams.get("section");
    // Appearance's groups link into the editor: General is Settings → General & appearance → Site identity, the rest Appearance.
    const id = url.pathname === "/admin/appearance" ? (section === "general" ? "site" : "appearance") : section;
    if (!id) continue;
    (out[id] ??= []).push(g.title, ...g.rows.map((r) => r.name));
  }
  return out;
}
