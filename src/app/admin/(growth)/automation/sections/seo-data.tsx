import Link from "@/components/admin/AdminLink";
import { settingsHref } from "@/lib/settings-areas";
import { SeoArea } from "./seo-area";

/**
 * Settings → System & operations → Data sync (the "data" area of the SEO settings document). Until D-154 it was "Data
 * sources" and also held the Google properties, DataForSEO and X topic spikes, which now have their own sections.
 */
export default async function SeoDataSection() {
  return (
    <>
      {await SeoArea({ area: "data" })}
      <p className="text-sm text-fg-muted">
        The Search Console and GA4 properties are in <Link className="link" href={settingsHref("search-console")}>Integrations → Search Console &amp; GA4</Link>,{" "}
        <Link className="link" href={settingsHref("dataforseo")}>DataForSEO</Link> is in Integrations, and <Link className="link" href={settingsHref("x-topic-spikes")}>X topic spikes</Link> in Editorial calendar.
      </p>
    </>
  );
}
