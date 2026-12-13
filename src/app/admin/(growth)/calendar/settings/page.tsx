import Link from "next/link";
import { redirect } from "next/navigation";
import { Flash } from "@/components/admin/Flash";
import { Card } from "@/components/admin/ui";
import { ConnectedCalendars } from "@/components/calendars/ConnectedCalendars";
import { SettingsAreaFrame } from "@/components/editorial/SettingsAreaFrame";
import { SettingsPanel, SettingsPanels } from "@/components/editorial/SettingsPanels";
import { ScrollToSection } from "@/components/editorial/WorkspaceNav";
import { Alert } from "@/components/ui/form";
import { oauthConfigured } from "@/lib/calendars/oauth";
import { listConnections } from "@/lib/calendars/store";
import { areaOfQuery, contentSectionAnchor, contentSettingsGroup, LIBRARY_PAGES, sectionsOfGroup, type ContentSettingsGroup } from "@/lib/content-settings";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { lastChangeOf, sectionSummaries } from "@/lib/editorial/settings-summaries";
import { moduleState } from "@/lib/modules";
import { CALENDAR_SETTINGS_PATH, sectionVisible, settingsHref, settingsKeptInCalendar, settingsSection, type SettingsSectionDef } from "@/lib/settings-areas";
import { SECTION_RENDERS } from "@/app/admin/settings/sections";
import { IntegrationReferences } from "@/app/admin/settings/sections/integration-directory";
import { AgentHiddenNotice, listedSections } from "@/app/admin/settings/stacked";

export const metadata = { title: "Editorial settings" };
export const dynamic = "force-dynamic";

/** The anchors of the two panels of Calendar & connections that are not registry sections. */
const CONNECTED_CALENDAR = "section-connected-calendar";
const TIME_ZONE = "section-editorial-time-zone";

/**
 * Editorial → Settings (D-211, replacing D-166's workspace): one area of content settings, chosen in the menu (its
 * Settings item opens to the ten areas of lib/content-settings.ts), drawn as collapsible panels, one per section. The
 * Editorial calendar and Content & publishing settings live only here (D-164): settingsHref() and their old addresses
 * open this page, and every form saves back here.
 *
 * Addresses: `?group=<area>` opens an area; an old group id (`?group=generation`, `?tab=sources`…) is sent to the area
 * it is in now. `?section=<id>` opens the area holding that section with its panel open and scrolled to, and is where a
 * saved form's message (`?ok=` / `?error=`) is shown, inside that panel. A section of another category opens in Admin
 * settings. The first panel is open when the address names none.
 */
export default async function CalendarSettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const query: Record<string, string | undefined> = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));

  const asked = query.section ? settingsSection(query.section) : undefined;
  if (asked && !settingsKeptInCalendar(asked.category)) redirect(settingsHref(asked.id));
  // An old address of a group (D-166 `?group=`, D-159 `?tab=`) opens the area it is in now, keeping the rest.
  const named = query.group ?? query.tab;
  const area = areaOfQuery((k) => query[k]);
  if (named && !asked && (named !== area.id || query.tab !== undefined) && contentSettingsGroup(named)) {
    const rest = new URLSearchParams(Object.entries(query).filter(([k, v]) => v !== undefined && k !== "group" && k !== "tab") as [string, string][]);
    rest.set("group", area.id);
    redirect(`${CALENDAR_SETTINGS_PATH}?${rest.toString()}`);
  }

  if (area.id === "library") return <LibraryArea area={area} />;

  const agent = await moduleState("seo-agent").catch(() => null);
  const visibility = { seoAgent: Boolean(agent?.installed) };
  const all = sectionsOfGroup(area);
  const shown = await listedSections(all.filter((s) => sectionVisible(s, visibility)));
  const hidden = all.length - shown.length;
  const flashIn = asked && shown.some((s) => s.id === asked.id) ? asked.id : null;
  const extra = area.id === "calendar" ? await calendarPanels(query, !flashIn) : [];
  const [renders, summaries, changed] = await Promise.all([Promise.all(shown.map((s) => SECTION_RENDERS[s.id]!.render(query))), sectionSummaries(shown.map((s) => s.id)), lastChangeOf(area)]);
  const opened = flashIn ?? (extra.length ? null : shown[0]?.id);
  const scrollTo = flashIn ? contentSectionAnchor(flashIn) : query.connected || query.error ? CONNECTED_CALENDAR : null;

  return (
    <SettingsAreaFrame area={area} changed={changed}>
      <div className="space-y-6">
        {await IntegrationReferences({ category: area.id === "content" ? "content" : "editorial" })}
        {!flashIn && extra.length === 0 && <Flash ok={query.ok} error={query.error} />}
        {hidden > 0 && !visibility.seoAgent && <AgentHiddenNotice shown={shown.length} hidden={hidden} reason={agent?.reason} />}
        <SettingsPanels area={area.id} searchable={shown.length + extra.length > 1}>
          {extra}
          {shown.map((s: SettingsSectionDef, i) => (
            <SettingsPanel
              key={s.id}
              anchor={contentSectionAnchor(s.id)}
              title={s.label}
              description={s.description}
              summary={summaries[s.id]}
              keywords={s.keywords ?? []}
              defaultOpen={s.id === opened}
              ownHeading={Boolean(SECTION_RENDERS[s.id]?.ownHeading)}
              flash={s.id === flashIn ? <Flash ok={query.ok} error={query.error} /> : undefined}
            >
              {renders[i] ?? <p className="text-sm text-fg-muted">Nothing to set here.</p>}
            </SettingsPanel>
          ))}
        </SettingsPanels>
      </div>
      <ScrollToSection anchor={scrollTo} />
    </SettingsAreaFrame>
  );
}

/**
 * Calendar & connections: the connected calendar (D-186; it was its own page, /admin/calendar/connect, which now opens
 * here) and the editorial time zone. The OAuth callback comes back here with `?connected=` or `?error=`.
 */
async function calendarPanels(query: Record<string, string | undefined>, first: boolean) {
  const connections = await listConnections();
  return [
    <SettingsPanel
      key="connected-calendar"
      anchor={CONNECTED_CALENDAR}
      title="Connected calendar"
      description="Choose the calendar your editorial dates live in: Google Calendar, Microsoft 365 (Outlook / Teams) or an iCal calendar. Every dated item becomes an event there, and moving or deleting an event there changes the item here. Nothing is published from the calendar: a moved post waits for you to press Schedule."
      summary={(() => {
        const active = connections.find((c) => c.active);
        return active ? `In use: ${active.calendarName ?? active.label ?? active.providerLabel} (${active.providerLabel}) · ${connections.length} connected` : connections.length ? `${connections.length} connected, none in use` : "No calendar connected: the dates stay with each item";
      })()}
      keywords={["google", "microsoft", "outlook", "teams", "ical", "caldav", "import", "sync", "events"]}
      defaultOpen={first}
      ownHeading={false}
      flash={
        query.connected ? (
          <Alert tone="success">Connected. Now pick which calendar to use, then press Use for the editorial calendar.</Alert>
        ) : query.error ? (
          <Alert tone="error">{query.error.slice(0, 200)}</Alert>
        ) : undefined
      }
    >
      <ConnectedCalendars connections={connections} oauth={oauthConfigured()} />
    </SettingsPanel>,
    <SettingsPanel
      key="time-zone"
      anchor={TIME_ZONE}
      title="Editorial time zone"
      description="The time zone of every calendar date and publishing time. It is the site's time zone, set in the site's configuration file (site.json, timeZone), not here."
      summary={editorialTimeZone()}
      keywords={["time zone", "timezone", "ist", "utc", "local time"]}
      defaultOpen={false}
      ownHeading={false}
    >
      <p className="text-sm text-fg">
        Dates and publishing times are read in <strong>{editorialTimeZone()}</strong>.
      </p>
    </SettingsPanel>,
  ];
}

/** Library: the record pages content flows work from. Each keeps its own address and is named under this area. */
function LibraryArea({ area }: { area: ContentSettingsGroup }) {
  return (
    <SettingsAreaFrame area={area}>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {LIBRARY_PAGES.map((p) => (
          <li key={p.id}>
            <Card className="h-full">
              <h2 className="text-base font-semibold text-fg">
                <Link className="hover:underline" href={p.href}>
                  {p.label}
                </Link>
              </h2>
              <p className="mt-1 text-sm leading-6 text-fg-muted">{p.description}</p>
              <Link className="link mt-3 inline-block text-sm" href={p.href}>
                Open {p.label.toLowerCase()}
              </Link>
            </Card>
          </li>
        ))}
      </ul>
    </SettingsAreaFrame>
  );
}
