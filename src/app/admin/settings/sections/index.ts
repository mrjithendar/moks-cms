import { AI_SEO_RENDERS, type SectionRender } from "@/app/admin/(growth)/automation/sections";
import { ContentFetchingSection, CrewaiRepositorySection } from "./agent-extras";
import BackupsSection from "./backups";
import DataForSeoSection from "./dataforseo";
import IntegrationDirectorySection from "./integration-directory";
import { CommentsSection, ContentStructureSection, EditorialHistorySection, EmailSenderSection, SignInSection, TitleTemplatesSection } from "./overviews";
import SearchConsoleSection from "./search-console";
import EditorialPublishingSection from "./editorial-publishing";
import TopicDiscoverySection from "./topic-discovery";
import TopicRankingSection from "./topic-ranking";
import ResearchChecksSection from "./research-checks";
import TopicValidationSection from "./topic-validation";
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

export type { SectionRender };

/**
 * What each section of the Settings area draws (lib/settings-areas.ts lists them, their names and categories). Called
 * by app/admin/settings/[category]/page.tsx with the address's query, so a render may be async; only the open section
 * is rendered. `available`: listed only while it has something to do.
 */
export type SectionImpl = { render: SectionRender; available?: () => Promise<boolean> };

export const SECTION_RENDERS: Record<string, SectionImpl> = {
  // General & appearance
  site: { render: SiteSection },
  appearance: { render: AppearanceSection },

  // Content & publishing
  "content-structure": { render: ContentStructureSection },
  members: { render: runtimeSection("members") },
  comments: { render: CommentsSection },
  "title-templates": { render: TitleTemplatesSection },

  // Editorial calendar
  "topic-discovery": { render: TopicDiscoverySection },
  "content-fetching": { render: ContentFetchingSection },
  "topic-ranking": { render: TopicRankingSection },
  "research-checks": { render: ResearchChecksSection },
  "topic-validation": { render: TopicValidationSection },
  "media-generation": { render: MediaGenerationSection },
  "draft-images": { render: DraftImagesSection },
  "media-limits": { render: runtimeSection("media-limits") },
  "media-ai-label": { render: runtimeSection("media-ai-label") },
  "media-alt-text": { render: MediaAltTextSection },
  "editorial-publishing": { render: EditorialPublishingSection },
  promotion: { render: PromotionSection },
  "editorial-history": { render: EditorialHistorySection },

  // Integrations: every connection and credential (D-154)
  "integration-directory": { render: IntegrationDirectorySection },
  "search-console": { render: SearchConsoleSection },
  analytics: { render: runtimeSection("analytics") },
  "x-api": { render: runtimeSection("x-api") },
  llm: { render: LiteLlmSection },
  "rag-connection": { render: runtimeSection("rag-connection") },
  "seo-agent": { render: SeoAgentSection },
  "crewai-repository": { render: CrewaiRepositorySection },
  dataforseo: { render: DataForSeoSection },
  cloudflare: { render: CloudflareSection },
  "media-storage": { render: MediaStorageSection },
  "cloudflare-stream": { render: runtimeSection("cloudflare-stream") },
  mux: { render: runtimeSection("mux") },
  "bunny-stream": { render: runtimeSection("bunny-stream") },
  email: { render: EmailProviderSection },
  razorpay: { render: RazorpaySection },
  calcom: { render: CalcomSection },
  social: { render: SocialSection },
  turnstile: { render: runtimeSection("turnstile") },

  // AI & SEO
  robots: { render: RobotsSection },
  verification: { render: runtimeSection("verification") },
  indexnow: { render: IndexNowSection },
  rag: { render: RagSection },

  // Users & access
  "sign-in": { render: SignInSection },
  avatars: { render: runtimeSection("avatars") },

  // Email & notifications
  "email-sender": { render: EmailSenderSection },
  "email-test": { render: EmailTestSection },

  // Media & storage
  "video-destinations": { render: runtimeSection("video-destinations") },
  "move-media": { render: MoveMediaSection, available: moveMediaAvailable },

  // Payments & bookings
  invoices: { render: InvoicesSection },

  // Python practice
  practice: { render: PracticeSection },

  // System & operations
  backups: { render: BackupsSection },
  "cloudflare-purge": { render: runtimeSection("cloudflare-purge") },

  // The SEO agent's own sections (AI & SEO → Settings until 2026-11-26).
  ...Object.fromEntries(Object.entries(AI_SEO_RENDERS).map(([id, render]) => [id, { render }])),
};
