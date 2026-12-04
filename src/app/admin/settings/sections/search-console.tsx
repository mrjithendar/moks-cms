import { SeoArea } from "@/app/admin/(growth)/automation/sections/seo-area";
import { GoogleConnection } from "@/components/seo/merged/SeoIntegrations";

/**
 * Settings → Integrations → Search Console & GA4: the service account and each property's state and sync health, then
 * the properties read, search types, URL Inspection and PageSpeed (the "search-console" area of the SEO settings
 * document). The properties were in "Data sources", behind the SEO agent, until D-154: they are the web worker's
 * settings and are editable without the agent now.
 */
export default async function SearchConsoleSection() {
  return (
    <>
      {await GoogleConnection()}
      {await SeoArea({ area: "search-console" })}
    </>
  );
}
