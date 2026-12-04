import { AI_SEO_RENDERS, type SectionRender } from "@/app/admin/(growth)/automation/sections";
import { ContentFetchingSection, CrewaiRepositorySection } from "./agent-extras";
import BackupsSection from "./backups";
import EditorialPublishingSection from "./editorial-publishing";
import TopicDiscoverySection from "./topic-discovery";
import TopicRankingSection from "./topic-ranking";
import ResearchChecksSection from "./research-checks";
import DraftImagesSection from "./draft-images";
import { EmailProviderSection, EmailTestSection } from "./email";
import { AppearanceSection, SiteSection } from "./general";
import IndexNowSection from "./indexnow";
import LiteLlmSection from "./litellm";
import InvoicesSection from "./invoices";
import MediaAltTextSection from "./media-alt-text";
import MediaGenerationSection from "./media-generation";
import PracticeSection from "./practice";
import PromotionSection from "./promotion";
import RagSection from "./rag";
import RobotsSection from "./robots";
import { CalcomSection, CloudflareSection, RazorpaySection, runtimeSection } from "./runtime";
import SeoAgentSection from "./seo-agent";
import SocialSection from "./social";
import { MediaStorageSection, moveMediaAvailable, MoveMediaSection } from "./storage";
import { SeoIntegrations } from "@/components/seo/merged/SeoIntegrations";

export type { SectionRender };

/**
 * What each section of the Settings area draws (lib/settings-areas.ts lists them, their names and categories). Called
 * by app/admin/settings/[category]/page.tsx with the address's query, so a render may be async; only the open section
 * is rendered. `available`: listed only while it has something to do.
 */
export type SectionImpl = { render: SectionRender; available?: () => Promise<boolean> };

export const SECTION_RENDERS: Record<string, SectionImpl> = {
  site: { render: SiteSection },
  appearance: { render: AppearanceSection },

  social: { render: SocialSection },
  turnstile: { render: runtimeSection("turnstile") },
  members: { render: runtimeSection("members") },
  avatars: { render: runtimeSection("avatars") },

  promotion: { render: PromotionSection },
  indexnow: { render: IndexNowSection },

  email: { render: EmailProviderSection },
  "email-test": { render: EmailTestSection },

  "media-storage": { render: MediaStorageSection },
  "video-destinations": { render: runtimeSection("video-destinations") },
  "move-media": { render: MoveMediaSection, available: moveMediaAvailable },

  razorpay: { render: RazorpaySection },
  invoices: { render: InvoicesSection },
  calcom: { render: CalcomSection },

  "editorial-publishing": { render: EditorialPublishingSection },
  "topic-discovery": { render: TopicDiscoverySection },
  "topic-ranking": { render: TopicRankingSection },
  "research-checks": { render: ResearchChecksSection },
  "draft-images": { render: DraftImagesSection },

  llm: { render: LiteLlmSection },
  "media-generation": { render: MediaGenerationSection },
  "media-limits": { render: runtimeSection("media-limits") },
  "media-ai-label": { render: runtimeSection("media-ai-label") },
  "media-alt-text": { render: MediaAltTextSection },

  "seo-agent": { render: SeoAgentSection },
  "content-fetching": { render: ContentFetchingSection },
  "crewai-repository": { render: CrewaiRepositorySection },

  verification: { render: runtimeSection("verification") },
  "search-console": { render: () => SeoIntegrations() },
  robots: { render: RobotsSection },

  analytics: { render: runtimeSection("analytics") },
  rag: { render: RagSection },
  "x-api": { render: runtimeSection("x-api") },

  practice: { render: PracticeSection },

  backups: { render: BackupsSection },
  cloudflare: { render: CloudflareSection },

  // The SEO agent's own sections (AI & SEO → Settings until 2026-11-26).
  ...Object.fromEntries(Object.entries(AI_SEO_RENDERS).map(([id, render]) => [id, { render }])),
};
