import type { ReactNode } from "react";
import AgentLimitsSection from "./agent-limits";
import AskTheBlogSection from "./ask-the-blog";
import EmbeddingsSection from "./embeddings";
import McpSection from "./mcp";
import MlSection from "./ml";
import SeoAiSection from "./seo-ai";
import SeoContentSection from "./seo-content";
import SeoCrawlerSection from "./seo-crawler";
import SeoDataSection from "./seo-data";
import SeoReportsSection from "./seo-reports";
import SeoRunsSection from "./seo-runs";
import SeoSchedulesSection from "./seo-schedules";
import SeoScoringSection from "./seo-scoring";
import SeoTopicsSection from "./seo-topics";
import SeoXTopicSpikesSection from "./seo-x-topic-spikes";

/**
 * The SEO agent's settings sections (AI & SEO → Settings, /admin/automation, until 2026-11-26). They are drawn in the
 * Settings area now, each under its category (lib/settings-areas.ts: Editorial calendar, AI & SEO, Integrations,
 * System & operations), and only while the SEO agent module is set up. One file per section, so two changes to different sections do not
 * touch the same file; only the open section is rendered, and each loads its own data and saves on its own.
 *
 * Most SEO areas and Run history are tab ids of lib/seo-intel/settings-meta.ts; the two tabs that work without the agent
 * (Google properties in "search-console", "dataforseo") are drawn by app/admin/settings/sections instead.
 */
export type SectionRender = (params: Record<string, string | undefined>) => ReactNode | Promise<ReactNode>;

export const AI_SEO_RENDERS: Record<string, SectionRender> = {
  "agent-limits": AgentLimitsSection,
  runs: SeoRunsSection,
  ai: SeoAiSection,
  ml: MlSection,
  "ask-the-blog": AskTheBlogSection,
  mcp: McpSection,
  data: SeoDataSection,
  "x-topic-spikes": SeoXTopicSpikesSection,
  topics: SeoTopicsSection,
  embeddings: EmbeddingsSection,
  schedules: SeoSchedulesSection,
  scoring: SeoScoringSection,
  content: SeoContentSection,
  crawler: SeoCrawlerSection,
  reports: SeoReportsSection,
};
