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
export type SectionImpl = {
  render: SectionRender;
  available?: () => Promise<boolean>;
  /** It draws its own heading (SectionHeading, with the section's label), so a page that stacks sections adds none (D-166). */
  ownHeading?: true;
};

export const SECTION_RENDERS: Record<string, SectionImpl> = {
  // General & appearance
  site: { render: SiteSection },
  appearance: { render: AppearanceSection },

  // Content & publishing
  "content-structure": { render: ContentStructureSection, ownHeading: true },
  members: { render: runtimeSection("members"), ownHeading: true },
  comments: { render: CommentsSection, ownHeading: true },
  "title-templates": { render: TitleTemplatesSection, ownHeading: true },

  // Editorial calendar
  "topic-discovery": { render: TopicDiscoverySection },
  "content-fetching": { render: ContentFetchingSection, ownHeading: true },
  "topic-ranking": { render: TopicRankingSection },
  "research-checks": { render: ResearchChecksSection },
  "topic-validation": { render: TopicValidationSection },
  "media-generation": { render: MediaGenerationSection, ownHeading: true },
  "draft-images": { render: DraftImagesSection },
  "media-limits": { render: runtimeSection("media-limits"), ownHeading: true },
  "media-ai-label": { render: runtimeSection("media-ai-label"), ownHeading: true },
  "media-alt-text": { render: MediaAltTextSection, ownHeading: true },
  "editorial-publishing": { render: EditorialPublishingSection },
  promotion: { render: PromotionSection, ownHeading: true },
  "editorial-history": { render: EditorialHistorySection, ownHeading: true },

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
  // X topic spikes starts with the status card's own heading (components/seo/merged/SeoIntegrations.tsx).
  ...Object.fromEntries(Object.entries(AI_SEO_RENDERS).map(([id, render]): [string, SectionImpl] => [id, id === "x-topic-spikes" ? { render, ownHeading: true } : { render }])),
};
