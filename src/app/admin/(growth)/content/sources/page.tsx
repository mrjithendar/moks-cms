import Link from "@/components/admin/AdminLink";
import { SettingsElsewhere } from "@/components/admin/SettingsParts";
import { buttonClass } from "@/components/ui/form";
import { SettingsAreaFrame } from "@/components/editorial/SettingsAreaFrame";
import { contentSettingsGroup, LIBRARY_PAGES } from "@/lib/content-settings";
import { SourcesManager, type SourceRow } from "@/components/news/SourcesManager";
import { credibilitySuggestions, listSources } from "@/lib/news/service";
import { settingsHref } from "@/lib/settings-areas";

export const metadata = { title: "Content sources" };

/** Editorial → Editorial Settings → Discovery → Content Sources → Content sources: the feeds and APIs every crew job can write from (news or any other content). How they are fetched is in Editorial → Editorial Settings → Discovery → Content Sources → Content fetching. */
export default async function ContentSourcesPage() {
  const [sources, suggestions] = await Promise.all([listSources(), credibilitySuggestions()]);
  return (
    <SettingsAreaFrame
      area={contentSettingsGroup("library")!}
      page={LIBRARY_PAGES.find((p) => p.id === "sources")!.label}
      actions={
        <Link href="/admin/crewai/flows?kind=content" className={buttonClass("secondary", "sm")}>
          Content flows
        </Link>
      }
      description="Feeds and official APIs content flows read, for news and for any other content. Fetched through the site's SSRF-safe fetcher, robots.txt honoured, paywalled hosts refused (docs/news/SOURCES.md).">
      <SourcesManager sources={JSON.parse(JSON.stringify(sources)) as SourceRow[]} suggestions={suggestions as { id: string; name: string; current: number; suggested: number; basis: string }[]} />
      <SettingsElsewhere href={settingsHref("content-fetching")}>how the sources are fetched (timeouts, limits, intervals) is in Editorial → Editorial Settings → Discovery → Content Sources → Content fetching.</SettingsElsewhere>
    </SettingsAreaFrame>
  );
}
