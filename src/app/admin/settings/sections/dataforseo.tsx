import { SeoArea } from "@/app/admin/(growth)/automation/sections/seo-area";
import { DataForSeoStatus } from "@/components/seo/merged/SeoIntegrations";

/**
 * Settings → Integrations → DataForSEO: whether the credentials are set (deployment Secret), spend and each job's last
 * run, then the switches, market, monthly cap and job schedules (the "dataforseo" area of the SEO settings document,
 * in "Data sources" behind the SEO agent until D-154).
 */
export default async function DataForSeoSection() {
  return (
    <>
      {await DataForSeoStatus()}
      {await SeoArea({ area: "dataforseo" })}
    </>
  );
}
