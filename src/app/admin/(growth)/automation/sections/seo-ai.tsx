import { JobSettingsCard } from "@/components/news/JobSettingsCard";
import { AgentSettingsGroup } from "@/components/seo/AgentSettingsGroup";
import { getNewsSettings } from "@/lib/news/service";
import { loadAgentSettings } from "@/lib/seo-agent/settings-client";
import { SeoArea } from "./seo-area";

/**
 * AI & SEO settings → AI and drafts: the "ai" area of the SEO settings document, then the models and quality gates
 * every crew job starts from (setting row `news`, lib/news/settings-fields.ts; a job can name its own models), then
 * the SEO agent's own group "crew-prompts": the optional prompt review before every crew (D-116).
 */
export default async function SeoAiSection() {
  const [news, agent] = await Promise.all([getNewsSettings(), loadAgentSettings()]);
  const jobs = JSON.parse(JSON.stringify(news)) as Record<string, unknown>;
  const env = process.env.NEWS_IMAGE_PROVIDER;
  return (
    <>
      {await SeoArea({ area: "ai" })}
      <JobSettingsCard group="models" initial={jobs} hints={env ? { image_provider: `NEWS_IMAGE_PROVIDER=${env} in the deployment overrides this.` } : {}} />
      <JobSettingsCard group="quality" initial={jobs} />
      <AgentSettingsGroup load={agent} groupId="crew-prompts" title="Crew prompt review" />
    </>
  );
}
