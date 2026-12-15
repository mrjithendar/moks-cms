import Link from "@/components/admin/AdminLink";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { Flash } from "@/components/admin/Flash";
import { AdminHeader } from "@/components/admin/ui";
import { ConnectedCalendarSummary } from "@/components/calendars/ConnectedCalendarSummary";
import { EditorialPublishingCard } from "@/components/editorial/EditorialPublishingCard";
import { EditorialSettingsSearch, EditorialSettingsSection, type ElsewhereSection, type EntryMeta } from "@/components/editorial/EditorialSettingsSections";
import { ScrollToSection } from "@/components/editorial/WorkspaceNav";
import { Alert } from "@/components/ui/form";
import { listConnections } from "@/lib/calendars/store";
import { CONTENT_SETTINGS_GROUPS } from "@/lib/content-settings";
import {
  EDITORIAL_LINKS,
  EDITORIAL_PANELS,
  EDITORIAL_SETTINGS_PAGES,
  EDITORIAL_SETTINGS_PATH,
  EDITORIAL_SETTINGS_SECTIONS,
  editorialPageOfSection,
  editorialSectionAnchor,
  editorialSettingsHref,
  editorialSettingsPage,
  entryAnchor,
  entryKey,
  sectionOfQuery,
  type EditorialPanelId,
  type EditorialSettingsEntry,
  type EditorialSettingsPageId,
} from "@/lib/editorial-settings";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { getEditorialSettings, POLICY_LABELS, type EditorialSettings } from "@/lib/editorial/settings";
import { lastChangeOf, sectionSummaries } from "@/lib/editorial/settings-summaries";
import { log } from "@/lib/log";
import { moduleState } from "@/lib/modules";
import { sectionVisible, settingsHref, settingsKeptInCalendar, settingsSection } from "@/lib/settings-areas";
import { SECTION_RENDERS } from "@/app/admin/settings/sections";
import { IntegrationReferences } from "@/app/admin/settings/sections/integration-directory";
import { AgentHiddenNotice, listedSections } from "@/app/admin/settings/stacked";

type Query = Record<string, string | undefined>;
type Connections = Awaited<ReturnType<typeof listConnections>>;
type Ctx = { query: Query; summaries: Record<string, string>; connections: Connections | null; publishing: EditorialSettings; timeZone: string };

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** The page's address with the same query (a section of another page is opened there, with its saved message). */
const withQuery = (path: string, query: Query) => {
  const q = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => e[1] !== undefined)).toString();
  return q ? `${path}?${q}` : path;
};

/**
 * Editorial → Editorial Settings (D-310, admin redesign Phase 6): full-width, searchable pages of vertically stacked
 * expandable sections (lib/editorial-settings.ts), with no tabs and no list of areas. Since D-319 the sections are on
 * four pages: Editorial settings (`page` "main": General and Content Types, at D-211's address, so the calendar OAuth
 * callback still lands here) and its sub-pages Discovery, Writing and Publishing, whose sections are drawn open. Each
 * page's search also finds the sections of the other pages, and links to them.
 *
 * Addresses: `?open=<section>` opens a section; `?section=<registry id>` opens the section holding that form, scrolls
 * to it and shows a saved form's message (`?ok=` / `?error=`) inside it; D-211's `?group=<area>` (and the older
 * `?group=` / `?tab=` ids) open the section the area's settings are in now. An address naming a section of another of
 * the four pages goes to that page with its query (every old address and saved form lands where its section is); a
 * registry section of another category opens in Admin settings. On Editorial settings itself, with nothing named, every
 * section starts closed.
 */
export async function EditorialSettingsView({ page, searchParams }: { page: EditorialSettingsPageId; searchParams: SearchParams }) {
  const raw = await searchParams;
  const query: Query = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const here = editorialSettingsPage(page);

  const asked = query.section ? settingsSection(query.section) : undefined;
  if (asked && !settingsKeptInCalendar(asked.category)) redirect(settingsHref(asked.id));
  const openSection = sectionOfQuery((k) => query[k]);
  if (openSection && editorialPageOfSection(openSection.id) !== page) redirect(withQuery(editorialSettingsPage(editorialPageOfSection(openSection.id)).path, query));

  const agent = await moduleState("seo-agent").catch(() => null);
  const visibility = { seoAgent: Boolean(agent?.installed) };
  const registry = EDITORIAL_SETTINGS_SECTIONS.flatMap((x) => x.entries).flatMap((e) => (e.kind === "section" ? [settingsSection(e.id)!] : []));
  const listed = new Set((await listedSections(registry.filter((d) => sectionVisible(d, visibility)))).map((d) => d.id));
  // What this page draws (the AgentHiddenNotice counts its own sections only).
  const ownRegistry = EDITORIAL_SETTINGS_SECTIONS.filter((x) => here.sections.includes(x.id)).flatMap((x) => x.entries).flatMap((e) => (e.kind === "section" ? [e.id] : []));
  const hidden = ownRegistry.filter((id) => !listed.has(id)).length;
  const shown = ownRegistry.length - hidden;

  const timeZone = editorialTimeZone();
  const [connections, publishing, summaries, changed] = await Promise.all([
    listConnections().catch((err) => {
      log.warn("editorial settings: calendar connections failed", { err });
      return null;
    }),
    getEditorialSettings(),
    sectionSummaries(ownRegistry.filter((id) => listed.has(id))),
    lastChangeOf({ audit: allAudit() }),
  ]);
  const ctx: Ctx = { query, summaries, connections, publishing, timeZone };

  // Where a saved form's message goes: the entry the address names (the publishing form's message goes to the half it was saved from).
  const flashEntry = asked ? entryOf(asked.id, query) : null;
  const flashKey = flashEntry && (flashEntry.kind === "panel" || listed.has(flashEntry.id)) ? entryKey(flashEntry) : null;

  const sections = await Promise.all(
    EDITORIAL_SETTINGS_SECTIONS.filter((sec) => here.sections.includes(sec.id)).map(async (sec) => {
      const entries = sec.entries.filter((e) => e.kind === "panel" || listed.has(e.id));
      const drawn = await Promise.all(entries.map((e) => drawEntry(e, ctx)));
      return { sec, entries, drawn };
    }),
  );

  const elsewhere = elsewhereSections(page, listed);
  const scrollTo = flashEntry && flashKey ? entryAnchor(flashEntry) : openSection ? editorialSectionAnchor(openSection.id) : null;
  const flashFor = flashKey;
  const flash = flashKey ? <Flash ok={query.ok} error={query.error} /> : undefined;

  return (
    <>
      <AdminHeader
        title={here.title}
        description={here.description}
        breadcrumbs={[
          { href: "/admin/calendar", label: "Editorial" },
          { href: EDITORIAL_SETTINGS_PATH, label: "Editorial Settings" },
          ...(page === "main" ? [] : [{ href: here.path, label: here.short }]),
        ]}
      />
      {changed && <p className="-mt-4 mb-6 text-xs text-fg-subtle">Last changed by {changed.actor} on {when(changed.at, timeZone)}</p>}
      <div className="space-y-6">
        {await IntegrationReferences({ category: "editorial" })}
        {!flashFor && <Flash ok={query.ok} error={query.error} />}
        {hidden > 0 && !visibility.seoAgent && <AgentHiddenNotice shown={shown} hidden={hidden} reason={agent?.reason} />}
        <EditorialSettingsSearch elsewhere={elsewhere}>
          {sections
            .filter((x) => x.entries.length > 0)
            .map(({ sec, entries, drawn }) => {
              const holdsFlash = entries.some((e) => entryKey(e) === flashFor);
              return (
                <EditorialSettingsSection
                  key={sec.id}
                  anchor={editorialSectionAnchor(sec.id)}
                  title={sec.label}
                  description={sec.description}
                  keywords={sec.keywords}
                  entries={drawn.map((d) => d.meta)}
                  defaultOpen={sec.id === openSection?.id || holdsFlash ? true : page !== "main" ? "wide" : false}
                  flashFor={holdsFlash ? flashFor : null}
                  flash={holdsFlash ? flash : undefined}
                >
                  {drawn.map((d) => d.node)}
                </EditorialSettingsSection>
              );
            })}
        </EditorialSettingsSearch>
      </div>
      <ScrollToSection anchor={scrollTo} />
    </>
  );
}

/**
 * The sections of the other pages that have something to show, for the search: what they are called and found by, and
 * the page that holds them.
 */
function elsewhereSections(page: EditorialSettingsPageId, listed: ReadonlySet<string>): ElsewhereSection[] {
  return EDITORIAL_SETTINGS_PAGES.filter((p) => p.id !== page).flatMap((p) =>
    EDITORIAL_SETTINGS_SECTIONS.filter((sec) => p.sections.includes(sec.id)).flatMap((sec) => {
      const entries = sec.entries
        .filter((e) => e.kind === "panel" || listed.has(e.id))
        .map((e) => {
          if (e.kind === "panel") {
            const panel = EDITORIAL_PANELS[e.id];
            return { title: panel.label, description: panel.description, keywords: panel.keywords };
          }
          const def = settingsSection(e.id)!;
          return { title: def.label, description: def.description, keywords: def.keywords ?? [] };
        });
      if (entries.length === 0) return [];
      return [{ id: sec.id, page: p.short, title: sec.label, description: sec.description, keywords: sec.keywords, entries, href: editorialSettingsHref(sec.id) }];
    }),
  );
}

/** Every audit-log target and action of the old areas, for one "Last changed" line for the whole page. */
function allAudit() {
  const targets = new Set<string>();
  const actions = new Set<string>();
  for (const g of CONTENT_SETTINGS_GROUPS) {
    g.audit.targets.forEach((t) => targets.add(t));
    (g.audit.actions ?? []).forEach((a) => actions.add(a));
  }
  return { targets: [...targets], actions: [...actions] };
}

const when = (iso: string, timeZone: string) => new Date(iso).toLocaleString("en-GB", { timeZone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

/** The entry a saved form belongs to: the publishing form saves under `editorial-publishing`, `?panel=` naming its half. */
function entryOf(id: string, query: Query): EditorialSettingsEntry {
  if (id === "editorial-publishing") return { kind: "panel", id: query.panel === "publishing-schedule" ? "publishing-schedule" : "publishing-policy" };
  return { kind: "section", id };
}

/** One entry: what it is called and found by, and what it draws. A form that fails to load says so; the rest of the page still works. */
async function drawEntry(e: EditorialSettingsEntry, ctx: Ctx): Promise<{ meta: EntryMeta; node: ReactNode }> {
  const key = entryKey(e);
  const anchor = entryAnchor(e);
  if (e.kind === "panel") {
    const panel = EDITORIAL_PANELS[e.id];
    return { meta: { key, anchor, title: panel.label, description: panel.description, keywords: panel.keywords, ownHeading: false, summary: panelSummary(e.id, ctx) }, node: drawPanel(e.id, ctx) };
  }
  const def = settingsSection(e.id)!;
  const render = SECTION_RENDERS[def.id];
  let node: ReactNode = null;
  try {
    node = render ? await render.render(ctx.query) : null;
  } catch (err) {
    log.warn("editorial settings: section failed", { id: def.id, err });
    node = <Alert tone="error">This setting could not be loaded. Reload the page to try again.</Alert>;
  }
  return {
    meta: { key, anchor, title: def.label, description: def.description, summary: ctx.summaries[def.id], keywords: def.keywords ?? [], ownHeading: Boolean(render?.ownHeading) },
    node: node ?? <p className="text-sm text-fg-muted">Nothing to set here.</p>,
  };
}

function panelSummary(id: EditorialPanelId, ctx: Ctx): string | undefined {
  const s = ctx.publishing;
  switch (id) {
    case "time-zone":
      return ctx.timeZone;
    case "connected-calendar": {
      const c = ctx.connections;
      if (!c) return undefined;
      const active = c.find((x) => x.active);
      return active ? `In use: ${active.calendarName ?? active.label ?? active.providerLabel} (${active.providerLabel}) · ${c.length} connected` : c.length ? `${c.length} connected, none in use` : "No calendar connected: the dates stay with each item";
    }
    case "publishing-policy":
      return [`Policy: ${s.policy ? POLICY_LABELS[s.policy] : "not chosen (drafts only)"}`, `approval ${s.requireApproval ? "required" : "not required"}`, s.paused ? "PAUSED" : "running"].join(" · ");
    case "publishing-schedule":
      return [`${s.times.length ? s.times.length : "any"} publishing time${s.times.length === 1 ? "" : "s"}`, s.limits.perDay ? `at most ${s.limits.perDay} a day` : "no daily limit", s.limits.perWeek ? `${s.limits.perWeek} a week` : ""].filter(Boolean).join(" · ");
    default:
      return undefined;
  }
}

function drawPanel(id: EditorialPanelId, ctx: Ctx): ReactNode {
  switch (id) {
    case "time-zone":
      return (
        <p className="text-sm text-fg">
          Dates, publishing times and slots are read in <strong>{ctx.timeZone}</strong>.
        </p>
      );
    case "connected-calendar":
      // The calendar in use, and a link to Integrations → Connected calendars, where calendars are connected (their
      // sign-ins and app passwords are credentials, so they are kept there and nowhere else).
      return ctx.connections ? (
        <p className="text-sm text-fg">
          <ConnectedCalendarSummary connection={ctx.connections.find((c) => c.active && c.calendarId) ?? null} />
        </p>
      ) : (
        <Alert tone="error">The connected calendars could not be loaded. Reload the page to try again.</Alert>
      );
    case "publishing-policy":
      return <EditorialPublishingCard initial={ctx.publishing} timeZone={ctx.timeZone} part="policy" />;
    case "publishing-schedule":
      return <EditorialPublishingCard initial={ctx.publishing} timeZone={ctx.timeZone} part="schedule" />;
    case "links-sources":
    case "links-topics":
    case "links-profiles":
      return (
        <Link className="link text-sm" href={EDITORIAL_LINKS[id]}>
          Open {EDITORIAL_PANELS[id].label.toLowerCase()}
        </Link>
      );
  }
}

