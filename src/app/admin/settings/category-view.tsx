import Link from "@/components/admin/AdminLink";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AdminSettingsWorkspace } from "@/components/admin/AdminSettingsWorkspace";
import { Flash } from "@/components/admin/Flash";
import { ScrollToSection, type SearchEntry, type WorkspaceSub } from "@/components/editorial/WorkspaceNav";
import { Card } from "@/components/admin/ui";
import { buttonClass } from "@/components/ui/form";
import { integrationGroupAnchor } from "@/lib/integration-catalogue";
import { keepQuery } from "@/lib/legacy-ai-addresses";
import { moduleState } from "@/lib/modules";
import { requireRole } from "@/lib/session";
import {
  aliasedCategoryHref,
  calendarSettingsTarget,
  DEFAULT_SETTINGS_CATEGORY,
  sectionsOf,
  sectionVisible,
  settingsCategory,
  settingsCategoryHref,
  settingsHref,
  settingsPart,
  settingsPartHref,
  settingsPartOf,
  settingsPartsOf,
  settingsSection,
  settingsSectionAnchor,
  settingsSectionTarget,
  subgroupLabel,
  SETTINGS_SECTIONS,
  SETTINGS_SUBGROUPS,
  visibleCategories,
  type SettingsSectionDef,
} from "@/lib/settings-areas";
import { SETTINGS_RELATED_PAGES } from "@/lib/settings-pages";
import { settingsReference } from "@/lib/user-guide-settings";
import { SECTION_RENDERS } from "./sections";
import { IntegrationReferences, IntegrationsDirectory, rowOfSection } from "./sections/integration-directory";
import { AgentHiddenNotice, listedSections, StackedSections } from "./stacked";

type Query = Record<string, string | string[] | undefined>;

/** The browser tab's title of a category's page, or of one of its pages of their own (D-317). */
export function settingsPageTitle(categoryId: string, partId?: string): string {
  const c = settingsCategory(categoryId);
  if (!c) return "Settings";
  const part = partId ? settingsPart(c.id, partId) : undefined;
  return part ? `${part.label} · ${c.label} settings` : `${c.label} settings`;
}

export async function SettingsCategoryView({ id, partId, raw }: { id: string; partId?: string; raw: Query }) {
  await requireRole("admin");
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
  // A page of its own inside the category (SETTINGS_PARTS, D-317): an unknown one opens the category (or the section
  // the address asks for), with the query kept.
  const parts = settingsPartsOf(category.id);
  const part = partId === undefined ? undefined : settingsPart(category.id, partId);
  if (partId !== undefined && !part) {
    const known = query.section ? settingsSection(query.section) : undefined;
    redirect(known ? settingsSectionTarget(known.id, raw) : keepQuery(settingsCategoryHref(category.id), raw));
  }
  /** Whether a section of this category is drawn on this page (the category's own, or one of its parts). */
  const onPage = (s: SettingsSectionDef) => settingsPartOf(s)?.id === part?.id;

  const seoAgent = await moduleState("seo-agent").catch(() => null);
  const visibility = { seoAgent: Boolean(seoAgent?.installed) };

  // A section asked under another category, or on another page of this one (D-317: `/admin/settings/ai-seo?section=robots`
  // is Search engines'), is sent to its own address, with the saved form's message and the rest of the query.
  const asked = query.section ? settingsSection(query.section) : undefined;
  if (asked && (asked.category !== category.id || !onPage(asked))) redirect(settingsSectionTarget(asked.id, raw));

  const all = SETTINGS_SECTIONS.filter((s) => s.category === category.id && onPage(s));
  // The sections with something to do now; one the address asks for is drawn even when it has nothing to do (Move
  // media once every file is on R2 still shows that it is done, as before D-169).
  const visibleInCategory = sectionsOf(category.id, visibility);
  const visible = visibleInCategory.filter(onPage);
  const listedInCategory = await listedSections(visibleInCategory);
  const shown = visible.filter((s) => listedInCategory.includes(s) || s.id === asked?.id);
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
  const sameTitle = shown.length === 1 && Boolean(SECTION_RENDERS[shown[0]!.id]?.ownHeading) && shown[0]!.label === (part ?? category).label;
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
    // Sections under headings: each heading is drawn above the first section under it, where a page draws more than
    // one heading (since D-317 each page of AI & SEO is one heading, which its title stands for).
    const eyebrows: Record<string, string> = {};
    if (new Set(shown.map((s) => subgroupLabel(category.id, s.subgroup)).filter(Boolean)).size > 1) {
      let last = "";
      for (const s of shown) {
        const h = subgroupLabel(category.id, s.subgroup);
        if (h && h !== last) eyebrows[s.id] = h;
        last = h;
      }
    }
    const related = part ? undefined : SETTINGS_RELATED_PAGES[category.id];
    const connections = await IntegrationReferences({ category: category.id });
    body = (
      <div className="space-y-8">
        {/* The connections card opens the page, except where the section's own heading stands for the page's
            (sameTitle, e.g. Python practice): above that heading it would open the page with no title, so it follows
            the section there. */}
        {!sameTitle && connections}
        {!flashIn && <Flash ok={query.ok} error={query.error} />}
        {waiting > 0 && <AgentHiddenNotice shown={shown.length} hidden={waiting} reason={seoAgent?.reason} of={parts.length > 0 ? "page" : "group"} />}
        {await StackedSections({ sections: shown, query, flashIn, single, eyebrows })}
        {/* Without the SEO agent, AI & automation (and its AI settings sub-items) is not in the menu: the category's
            own page then lists its other pages, whose settings work without the agent (robots.txt, IndexNow, RAG). */}
        {!part && parts.length > 0 && !visibility.seoAgent && <OtherPartsCard categoryLabel={category.label} parts={parts.map((p) => ({ ...p, href: settingsPartHref(category.id, p.id), sections: listedInCategory.filter((s) => settingsPartOf(s)?.id === p.id) }))} />}
        {sameTitle && connections}
        {related && <RelatedPagesCard {...related} />}
      </div>
    );
    navSections =
      parts.length === 0
        ? shown.map((s) => ({ id: s.id, label: s.label, href: `#${settingsSectionAnchor(s.id)}`, current: s.id === flashIn, ...(eyebrows[s.id] ? { heading: eyebrows[s.id] } : {}) }))
        : categorySections(category.id, listedInCategory, shown, flashIn);
  }

  return (
    <AdminSettingsWorkspace categories={categories} current={category} part={part} sections={navSections} section={flashIn ?? undefined} search={search} fields={fieldNames()} query={query.q?.slice(0, 100)} header={!sameTitle}>
      {body}
      <ScrollToSection anchor={scrollTo} />
    </AdminSettingsWorkspace>
  );
}

/**
 * The Section select of a category with pages of their own (D-317): every listed section of the category, under the
 * name of the page it is on; one on this page scrolls to it, one on another page opens that page at it.
 */
function categorySections(categoryId: SettingsSectionDef["category"], listed: readonly SettingsSectionDef[], shown: readonly SettingsSectionDef[], flashIn: string | null): WorkspaceSub[] {
  const category = settingsCategory(categoryId)!;
  const sections = [...shown, ...listed.filter((s) => !shown.includes(s))].sort((a, b) => SETTINGS_SECTIONS.indexOf(a) - SETTINGS_SECTIONS.indexOf(b));
  let last = "";
  return sections.map((s) => {
    const here = shown.includes(s);
    const heading = settingsPartOf(s)?.label ?? (subgroupLabel(categoryId, s.subgroup) || category.label);
    const entry: WorkspaceSub = { id: s.id, label: s.label, href: here ? `#${settingsSectionAnchor(s.id)}` : settingsHref(s.id), current: s.id === flashIn, ...(heading !== last ? { heading } : {}) };
    last = heading;
    return entry;
  });
}

/** A category's other pages and what is on each (D-317), for when the menu does not list them. */
function OtherPartsCard({ categoryLabel, parts }: { categoryLabel: string; parts: readonly { id: string; label: string; href: string; sections: readonly SettingsSectionDef[] }[] }) {
  const withSettings = parts.filter((p) => p.sections.length > 0);
  if (withSettings.length === 0) return null;
  return (
    <section aria-labelledby="other-parts-h" className="space-y-3 border-t border-line pt-8">
      <h3 id="other-parts-h" className="text-lg font-semibold text-fg">
        More {categoryLabel} settings
      </h3>
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-2">
        {withSettings.map((p) => (
          <li key={p.id} className="min-w-0">
            <Link href={p.href} className="block h-full rounded-xl border border-line bg-surface px-4 py-3 shadow-xs transition-colors hover:border-line-strong hover:bg-surface-muted">
              <span className="font-medium text-fg">{p.label}</span>
              <span className="mt-0.5 block text-sm text-fg-muted">{p.sections.map((s) => s.label).join(", ")}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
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
