import { AI_SEO_RENDERS, type SectionRender } from "@/app/admin/(growth)/automation/sections";
import { ContentFetchingSection, CrewaiRepositorySection } from "./agent-extras";
import AgentSlosSection from "./agent-slos";
import BackupsSection from "./backups";
import CalendarsSection from "./calendars";
import DataForSeoSection from "./dataforseo";
import IntegrationDirectorySection from "./integration-directory";
import { CommentsSection, ContentStructureSection, EditorialHistorySection, EmailSenderSection, SignInSection, TitleTemplatesSection } from "./overviews";
import SearchConsoleSection from "./search-console";
import EditorialPublishingSection from "./editorial-publishing";
import TopicDiscoverySection from "./topic-discovery";
import TopicRankingSection from "./topic-ranking";
import ResearchChecksSection from "./research-checks";
import StuckAlertsSection from "./stuck-alerts";
import TopicValidationSection from "./topic-validation";
import DraftImagesSection from "./draft-images";
import { EmailProviderSection, EmailTestSection } from "./email";
import { MailchimpSection, NewsletterSection, WebPushSection } from "./follow";
import { AppearanceSection, SiteSection } from "./general";
import IndexNowSection from "./indexnow";
import LabSection from "./lab";
import LiteLlmSection from "./litellm";
import InvoicesSection from "./invoices";
import MediaAltTextSection from "./media-alt-text";
import MediaGenerationSection from "./media-generation";
import PracticeSection from "./practice";
import PromotionSection from "./promotion";
import RagSection from "./rag";
import RobotsSection from "./robots";
import SecuritySection from "./security";
import { CalcomSection, CloudflareSection, RazorpaySection, runtimeSection } from "./runtime";
import SeoAgentSection from "./seo-agent";
import SocialSection from "./social";
import { MediaStorageSection, moveMediaAvailable, MoveMediaSection } from "./storage";
import QualityReviewSection from "./quality-review";

export type { SectionRender };

/**
 * What each section of the Settings area draws (lib/settings-areas.ts lists them, their names and categories). Called
 * with the address's query, so a render may be async: Admin settings (app/admin/settings/[category]/page.tsx) and
 * Editorial → Settings draw all of a group's sections one after the other (D-166, D-169); Integrations draws
 * only the one its address opens, under that integration's row. `available`: listed only while it has something to do.
 */
export type SectionImpl = {
  render: SectionRender;
  available?: () => Promise<boolean>;
  /** It draws its own heading (SectionHeading, with the section's label), so a page that stacks sections adds none (D-166). */
  ownHeading?: true;
};

const AI_SEO_OWN_HEADING = new Set(["x-topic-spikes", "agent-limits", "ask-the-blog", "mcp", "ml"]);

export const SECTION_RENDERS: Record<string, SectionImpl> = {
  // General
  site: { render: SiteSection, ownHeading: true },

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
  "quality-review": { render: QualityReviewSection },
  "media-limits": { render: runtimeSection("media-limits", { fold: true }), ownHeading: true },
  "media-ai-label": { render: runtimeSection("media-ai-label"), ownHeading: true },
  "media-alt-text": { render: MediaAltTextSection, ownHeading: true },
  "editorial-publishing": { render: EditorialPublishingSection },
  "stuck-alerts": { render: StuckAlertsSection },
  promotion: { render: PromotionSection, ownHeading: true },
  "editorial-history": { render: EditorialHistorySection, ownHeading: true },

  // Users & access
  "sign-in": { render: SignInSection, ownHeading: true },
  avatars: { render: runtimeSection("avatars"), ownHeading: true },

  // Billing & payments
  invoices: { render: InvoicesSection, ownHeading: true },

  // Appearance & theme
  appearance: { render: AppearanceSection, ownHeading: true },

  // Integrations: every connection and credential (D-154), each drawn under its row of the directory (D-169)
  "integration-directory": { render: IntegrationDirectorySection },
  "search-console": { render: SearchConsoleSection },
  analytics: { render: runtimeSection("analytics") },
  "x-api": { render: runtimeSection("x-api") },
  "distribution-channels": { render: runtimeSection("distribution-channels") },
  "distribution-settings": { render: runtimeSection("distribution-settings") },
  "bing-webmaster": { render: runtimeSection("bing-webmaster") },
  "lab-github": { render: runtimeSection("lab-github") },
  "alertmanager": { render: runtimeSection("alertmanager") },
  llm: { render: LiteLlmSection },
  "rag-connection": { render: runtimeSection("rag-connection") },
  "seo-agent": { render: SeoAgentSection },
  "crewai-repository": { render: CrewaiRepositorySection },
  dataforseo: { render: DataForSeoSection },
  calendars: { render: CalendarsSection },
  cloudflare: { render: CloudflareSection },
  "media-storage": { render: MediaStorageSection },
  "cloudflare-stream": { render: runtimeSection("cloudflare-stream") },
  mux: { render: runtimeSection("mux") },
  "bunny-stream": { render: runtimeSection("bunny-stream") },
  email: { render: EmailProviderSection },
  mailchimp: { render: MailchimpSection },
  razorpay: { render: RazorpaySection },
  calcom: { render: CalcomSection },
  social: { render: SocialSection },
  turnstile: { render: runtimeSection("turnstile") },

  // AI & SEO
  robots: { render: RobotsSection, ownHeading: true },
  verification: { render: runtimeSection("verification"), ownHeading: true },
  indexnow: { render: IndexNowSection, ownHeading: true },
  rag: { render: RagSection, ownHeading: true },
  "claim-verification-pilot": { render: runtimeSection("claim-verification-pilot"), ownHeading: true },
  lab: { render: LabSection },
  "lab-switches": { render: runtimeSection("lab-switches"), ownHeading: true },
  "lab-limits": { render: runtimeSection("lab-limits", { fold: true }), ownHeading: true },
  "lab-publishing": { render: runtimeSection("lab-publishing"), ownHeading: true },
  "seo-intel-pauses": { render: runtimeSection("seo-intel-pauses"), ownHeading: true },
  "indexing-settings": { render: runtimeSection("indexing-settings"), ownHeading: true },

  // Email & notifications
  "email-sender": { render: EmailSenderSection, ownHeading: true },
  "email-test": { render: EmailTestSection, ownHeading: true },
  newsletter: { render: NewsletterSection, ownHeading: true },
  "web-push": { render: WebPushSection, ownHeading: true },

  // Media & storage
  "video-destinations": { render: runtimeSection("video-destinations"), ownHeading: true },
  "move-media": { render: MoveMediaSection, available: moveMediaAvailable, ownHeading: true },

  // Security & privacy
  security: { render: SecuritySection },

  // System & operations
  backups: { render: BackupsSection, ownHeading: true },
  "cloudflare-purge": { render: runtimeSection("cloudflare-purge"), ownHeading: true },
  "editorial-timeline": { render: runtimeSection("editorial-timeline"), ownHeading: true },
  "agent-slos": { render: () => AgentSlosSection(), ownHeading: true },

  // Python practice
  practice: { render: PracticeSection, ownHeading: true },

  // The SEO agent's own sections (AI & SEO → Settings until 2026-11-26). Those that start with a heading of their own:
  // X topic spikes (the status card's, components/seo/merged/SeoIntegrations.tsx) and the AI & SEO sections drawn by
  // their own components; the others are one area of the SEO settings document (seo-area.tsx), headed by the page.
  ...Object.fromEntries(Object.entries(AI_SEO_RENDERS).map(([id, render]): [string, SectionImpl] => [id, AI_SEO_OWN_HEADING.has(id) ? { render, ownHeading: true } : { render }])),
};
