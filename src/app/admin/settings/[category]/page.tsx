import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AdminSettingsWorkspace } from "@/components/admin/AdminSettingsWorkspace";
import { Flash } from "@/components/admin/Flash";
import { PageViewPicker } from "@/components/admin/PageViewPicker";
import { ScrollToSection, type SearchEntry, type WorkspaceSub } from "@/components/editorial/WorkspaceNav";
import { Card } from "@/components/admin/ui";
import { buttonClass } from "@/components/ui/form";
import { integrationGroupAnchor } from "@/lib/integration-catalogue";
import { moduleState } from "@/lib/modules";
import { requireRole } from "@/lib/session";
import { aliasedCategoryHref, calendarSettingsTarget, DEFAULT_SETTINGS_CATEGORY, sectionsOf, sectionVisible, settingsCategory, settingsCategoryHref, settingsHref, settingsSection, settingsSectionAnchor, subgroupLabel, SETTINGS_SECTIONS, SETTINGS_SUBGROUPS, visibleCategories } from "@/lib/settings-areas";
import { SETTINGS_RELATED_PAGES } from "@/lib/settings-pages";
import { settingsReference } from "@/lib/user-guide-settings";
import { SECTION_RENDERS } from "../sections";
import { IntegrationReferences, IntegrationsDirectory, rowOfSection } from "../sections/integration-directory";
import { AgentHiddenNotice, listedSections, StackedSections } from "../stacked";

export const dynamic = "force-dynamic";

type Params = Promise<{ category: string }>;
type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const c = settingsCategory((await params).category);
  return { title: c ? `${c.label} settings` : "Settings" };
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
 * (`?ok=` / `?error=`) there. A section asked under another category is sent to its own address; an old category
 * address (CATEGORY_ALIASES) to its new one; the content categories to Editorial → Settings (D-164); any
 * other category to General. `?q=` fills the navigation's search.
 *
 * The SEO agent's sections are listed only while the agent is set up (lib/modules.ts); a group says how many of its
 * settings wait for it, and an Integrations section that belongs to it says how to set it up.
 */
export default async function SettingsCategoryPage({ params, searchParams }: { params: Params; searchParams: Query }) {
  await requireRole("admin");
  const [{ category: id }, raw] = await Promise.all([params, searchParams]);
  const category = settingsCategory(id);
  if (!category) {
    // Old category addresses (CATEGORY_ALIASES: D-149, D-154) open the category that has their settings now; any
    // other unknown name opens General (D-169).
    redirect(aliasedCategoryHref(id, raw) ?? settingsCategoryHref(DEFAULT_SETTINGS_CATEGORY));
  }
  // Editorial calendar and Content & publishing are the calendar's (D-164): Editorial → Settings.
  const inCalendar = calendarSettingsTarget(category.id, raw);
  if (inCalendar) redirect(inCalendar);
  const query: Record<string, string | undefined> = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));

  const seoAgent = await moduleState("seo-agent").catch(() => null);
  const visibility = { seoAgent: Boolean(seoAgent?.installed) };

  const asked = query.section ? settingsSection(query.section) : undefined;
  if (asked && asked.category !== category.id) redirect(settingsHref(asked.id));

  const all = SETTINGS_SECTIONS.filter((s) => s.category === category.id);
  // The sections with something to do now; one the address asks for is drawn even when it has nothing to do (Move
  // media once every file is on R2 still shows that it is done, as before D-169).
  const visible = sectionsOf(category.id, visibility);
  const listedNow = await listedSections(visible);
  const shown = visible.filter((s) => listedNow.includes(s) || s.id === asked?.id);
  // A category whose every section waits for a module is not in the list; opened by address it is still drawn (with
  // the notice), so the person learns why.
  const listed = visibleCategories(visibility);
  const categories = listed.some((c) => c.id === category.id) ? listed : [...listed, { ...category, sections: [] }];
  const search: SearchEntry[] = listed.flatMap((c) => c.sections.map((s) => ({ ...s, href: settingsHref(s.id), groupLabel: c.label })));
  // The sections that wait for the SEO agent (a section with nothing to do now, like Move media, is simply not drawn).
  const waiting = all.filter((s) => !sectionVisible(s, visibility)).length;

  let body: ReactNode;
  let navSections: WorkspaceSub[];
  let flashIn: string | null = null;
  // Where `?section=` scrolls to: the section, or (Integrations) the row its form opens under, so the row's name,
  // state and Close stay in view above the form.
  let scrollTo: string | null = null;
  // A category of one section that draws its own heading under the category's name: that heading stands for both.
  const sameTitle = shown.length === 1 && Boolean(SECTION_RENDERS[shown[0]!.id]?.ownHeading) && shown[0]!.label === category.label;
  if (category.id === "integrations") {
    // The directory, with the asked section's forms (only those) under its row.
    const open = asked && asked.id !== "integration-directory" ? asked : null;
    flashIn = open?.id ?? null;
    const row = open ? rowOfSection(open.id) : undefined;
    scrollTo = open ? (row ? `integration-${row}` : settingsSectionAnchor(open.id)) : null;
    const panel = !open ? null : sectionVisible(open, visibility) ? (
      <>
        <Flash ok={query.ok} error={query.error} />
        {await SECTION_RENDERS[open.id]!.render(query)}
      </>
    ) : (
      <AgentNotSetUp reason={seoAgent?.reason} />
    );
    body = (
      <div className="space-y-6">
        {!open && <Flash ok={query.ok} error={query.error} />}
        {await IntegrationsDirectory({ open: open && panel ? { section: open, panel } : null })}
      </div>
    );
    navSections = SETTINGS_SUBGROUPS.integrations.map((g) => ({ id: g.id, label: g.label, href: `#${integrationGroupAnchor(g.id)}` }));
  } else {
    flashIn = asked && shown.some((s) => s.id === asked.id) ? asked.id : null;
    scrollTo = flashIn ? settingsSectionAnchor(flashIn) : null;
    const single = shown.length === 1;
    // AI & SEO lists its sections under headings: each heading is drawn above the first section under it.
    const eyebrows: Record<string, string> = {};
    let last = "";
    for (const s of shown) {
      const h = subgroupLabel(category.id, s.subgroup);
      if (h && h !== last) eyebrows[s.id] = h;
      last = h;
    }
    const related = SETTINGS_RELATED_PAGES[category.id];
    const connections = await IntegrationReferences({ category: category.id });
    body = (
      <div className="space-y-8">
        {/* AI & SEO settings is the first view of AI & Automation → AI settings (D-312): the select opens the AI records
            that are set once (categories, import & export, ML models, the article index). */}
        {category.id === "ai-seo" && <PageViewPicker group="ai-settings" current="settings" />}
        {/* The connections card opens the page, except where the section's own heading stands for the page's
            (sameTitle, e.g. Python practice): above that heading it would open the page with no title, so it follows
            the section there. */}
        {!sameTitle && connections}
        {!flashIn && <Flash ok={query.ok} error={query.error} />}
        {waiting > 0 && <AgentHiddenNotice shown={shown.length} hidden={waiting} reason={seoAgent?.reason} />}
        {await StackedSections({ sections: shown, query, flashIn, single, eyebrows })}
        {sameTitle && connections}
        {related && <RelatedPagesCard {...related} />}
      </div>
    );
    navSections = shown.map((s) => ({ id: s.id, label: s.label, href: `#${settingsSectionAnchor(s.id)}`, current: s.id === flashIn, ...(eyebrows[s.id] ? { heading: eyebrows[s.id] } : {}) }));
  }

  return (
    <AdminSettingsWorkspace categories={categories} current={category} sections={navSections} section={flashIn ?? undefined} search={search} fields={fieldNames()} query={query.q?.slice(0, 100)} header={!sameTitle}>
      {body}
      <ScrollToSection anchor={scrollTo} />
    </AdminSettingsWorkspace>
  );
}

/** The pages a group's settings are about (lib/settings-pages.ts): records and operations with pages of their own. */
function RelatedPagesCard({ title, description, pages }: { title: string; description: string; pages: readonly { href: string; label: string; description: string }[] }) {
  return (
    <section aria-labelledby="related-pages-h" className="space-y-3 border-t border-line pt-8">
      <div className="min-w-0">
        <h3 id="related-pages-h" className="text-lg font-semibold text-fg">
          {title}
        </h3>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-fg-muted">{description}</p>
      </div>
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-2">
        {pages.map((p) => (
          <li key={p.href} className="min-w-0">
            <Link href={p.href} className="block h-full rounded-xl border border-line bg-surface px-4 py-3 shadow-xs transition-colors hover:border-line-strong hover:bg-surface-muted">
              <span className="font-medium text-fg">{p.label}</span>
              <span className="mt-0.5 block text-sm text-fg-muted">{p.description}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function AgentNotSetUp({ reason }: { reason?: string }) {
  return (
    <Card>
      <h2 className="text-lg font-semibold text-fg">The SEO agent is not set up</h2>
      <div className="mt-2 space-y-3 text-sm text-fg-muted">
        {reason && <p>{reason}</p>}
        <p>These settings belong to the SEO agent, an optional module of the admin. They are listed here once it is set up; everything else in Settings works without it.</p>
        <Link href={settingsHref("seo-agent")} className={buttonClass("primary", "sm")}>
          Set up the SEO agent
        </Link>
      </div>
    </Card>
  );
}

/** The names of the fields in each section, from the user guide's settings reference, for the navigation's search. */
function fieldNames(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const g of settingsReference()) {
    const url = new URL(g.href, "http://x");
    const section = url.searchParams.get("section");
    // Appearance's groups link into the editor: General is Admin settings → General → Site identity, the rest Appearance & theme.
    const id = url.pathname === "/admin/appearance" ? (section === "general" ? "site" : "appearance") : section;
    if (!id) continue;
    (out[id] ??= []).push(g.title, ...g.rows.map((r) => r.name));
  }
  return out;
}
