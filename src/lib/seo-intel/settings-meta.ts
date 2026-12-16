/**
 * Presentation metadata for Settings → SEO (client-safe: no database imports). The settings document itself, its
 * validation and defaults stay in settings.ts; this only says how to group and explain it.
 */

import { settingsHref } from "@/lib/settings-areas";

export type SettingsTab = { id: string; label: string; sections: string[]; description: string };

/**
 * Sections not listed here land in "Other", so a new settings section is never hidden. Each tab id is a section of the
 * Settings area (lib/settings-areas.ts) that draws that tab alone. "Data sources" and "Content & links" were split by
 * D-154: the Google properties belong to the Search Console & GA4 integration, DataForSEO is an integration of its own,
 * X topic spikes and the calendar topics are Editorial calendar's, sync stays under System & operations.
 */
export const SETTINGS_TABS: SettingsTab[] = [
  { id: "search-console", label: "Google properties", sections: ["google"], description: "Which Search Console and GA4 properties are read, the search types, URL Inspection and PageSpeed." },
  { id: "data", label: "Data sync", sections: ["sync"], description: "How far back Search Console and GA4 data is read, how long it is kept, and the request limits of one sync." },
  { id: "dataforseo", label: "DataForSEO", sections: ["dataforseo"], description: "DataForSEO for search volume, keyword difficulty, live rankings and backlinks: the market, the monthly cap and the jobs." },
  { id: "x-topic-spikes", label: "X topic spikes", sections: ["x"], description: "Once a day, how many posts on X matched each of your topics, and a calendar idea when one jumps." },
  { id: "schedules", label: "Schedules", sections: ["schedules"], description: "When the web worker runs each job (UTC). While the SEO agent is on, the jobs its flows own run as flows on their own schedules instead (AI & automation → Flows → Schedules)." },
  { id: "scoring", label: "Scoring & rules", sections: ["weights", "thresholds"], description: "How recommendations are found and ranked (docs/seo/SCORING.md)." },
  { id: "topics", label: "Topics & keywords", sections: ["keywords", "editorial"], description: "Keyword opportunities from search demand, and extra editorial calendar topics." },
  { id: "content", label: "Internal links & submission", sections: ["links", "submission"], description: "Internal-linking limits and search-engine submission." },
  { id: "ai", label: "AI & drafts", sections: ["drafts", "llm", "aiVisibility"], description: "AI drafting through LiteLLM (always stops at human review), the optional explanation model, and AI visibility (are AI assistants citing the site?)." },
  { id: "crawler", label: "Crawler", sections: ["crawler"], description: "Limits for the technical SEO crawl of this site." },
  { id: "reports", label: "Reports", sections: ["reports"], description: "Report email (weekly and monthly briefings, and the reports made in the CrewAI console), the email template, attachments and download links, and how long console reports are kept." },
  { id: "runs", label: "Run history", sections: ["runHistory"], description: "What the CrewAI console keeps of each SEO agent run: model-call transcripts, and how long log lines and transcripts are kept." },
];

export const SECTION_LABELS: Record<string, string> = {
  google: "Google properties",
  sync: "Sync and retention",
  schedules: "Schedules (UTC; weekday 0 = Sunday)",
  weights: "Scoring weights (relative; renormalised when an input is missing)",
  thresholds: "Rule thresholds",
  crawler: "Technical crawler",
  llm: "LLM enrichment (optional; off by default; LiteLLM's fast alias)",
  reports: "Reports (email only after recipients are set and email is enabled)",
  drafts: "AI drafts (automation stops at “ready for review”; LiteLLM's default alias; LiteLLM's budgets apply)",
  links: "Internal linking limits (conservative by default)",
  submission: "Search-engine submission (kill switch: SEO_SUBMISSION_ENABLED)",
  keywords: "Keyword opportunities",
  editorial: "Editorial calendar topics (extra topics merged into the suggestion engine)",
  aiVisibility: "AI visibility (weekly prompts to AI assistants with web search; API keys only in the site's Secret)",
  dataforseo: "DataForSEO (pay as you go; credentials DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD in the site's Secret)",
  x: "X topic spikes (X API, pay per request; the bearer token is in Settings → Integrations → X API)",
  runHistory: "Run history (CrewAI console: Admin → AI & automation → CrewAI console)",
};

/** One line of help per field that isn't self-explanatory, keyed by its dotted path. */
export const FIELD_HELP: Record<string, string> = {
  "reports.recipients": "The addresses offered when a report is emailed, and the ones the weekly and monthly briefings go to.",
  "reports.subjectTemplate": "Subject of report emails: {title}, {period} (the dates) and {site} are filled in.",
  "reports.introText": "A first paragraph for every report email (optional).",
  "reports.attachPdf": "Attach the PDF when it fits the size below; otherwise the email carries a download link.",
  "reports.attachMaxMb": "The largest PDF to attach, in MB. 0 = the email provider's limit (SES 40 MB, Mailgun 25 MB, SMTP 10 MB). A bigger PDF is sent as a download link.",
  "reports.linkHours": "How long the download link in a report email works, in hours. 0 = the longest Cloudflare R2 allows (7 days). Signing in to the admin always works.",
  "reports.keepDays": "Console reports and their files are deleted this many days after they were made. 0 = kept until you delete them.",
  "aiVisibility.enabled": "Master switch for the weekly run. Each assistant also needs its switch below and its LiteLLM alias.",
  "aiVisibility.brandNames": "Names that count as a mention besides the site name and host, e.g. the author's name.",
  "aiVisibility.aliases.claude": "LiteLLM alias pointing at a Claude model (Anthropic web search). Empty: Claude is not asked.",
  "aiVisibility.aliases.chatgpt": "LiteLLM alias pointing at an OpenAI model with web search (a search model). Empty: ChatGPT is not asked.",
  "aiVisibility.aliases.perplexity": "LiteLLM alias pointing at a Perplexity Sonar model. Empty: Perplexity is not asked.",
  "aiVisibility.aliases.gemini": "LiteLLM alias pointing at a Gemini model with Google Search grounding. Empty: Gemini is not asked.",
  "runHistory.transcripts": "Keep each model call's system prompt, prompt and answer, so a run's log can show exactly what an agent was asked and said. Off: only tokens, cost and time are kept. Applies from the agent's next call (within a minute).",
  "runHistory.logs": "Keep each run's structured log lines: steps, model and tool calls, retries, conditions and errors, with passwords, keys and tokens redacted. Off: only the steps, their detail and the outcome are kept (the service log still has every line). On by default.",
  "runHistory.stepIo": "Keep what went into and came out of each step: sizes, keys and short redacted previews, and the whole answer of a custom flow's crew step (redacted, at most 60,000 characters), never other whole payloads. On by default.",
  "runHistory.logRetentionDays": "Run log lines older than this are deleted by the daily retention job. Runs, their steps, cost and outcome are kept.",
  "runHistory.transcriptRetentionDays": "Model-call transcripts older than this are deleted by the daily retention job.",
  "aiVisibility.providers.google_ai_overview": "The AI Overview on Google's results page, read through DataForSEO (needs its credentials; billed by DataForSEO, counted here).",
  "dataforseo.enabled": "Master switch. Nothing is bought while off or while the credentials are missing.",
  "x.enabled": "Master switch. Nothing is sent to X while off, while no topic is set or while the bearer token is missing.",
  "x.topics": "One X search query per topic, e.g. kubernetes -is:retweet lang:en. Name it with \"Label | query\" (Kubernetes | kubernetes OR k8s -is:retweet). Every topic is one request per run (X bills per request; see console.x.com).",
  "x.hourUtc": "Hour (UTC, 0-23) of the daily check. Empty: no scheduled check, only Run now in Search Console & GA4 → X topic spikes.",
  "x.spikeRatio": "A topic is a spike when its latest full day has at least this many times the median posts of the days before (2 = double). Empty: counts are stored, no calendar ideas are added.",
  "x.minPosts": "A spike also needs at least this many posts that day, so a quiet topic going from 1 to 3 posts does not count. Empty: no minimum.",
  "x.monthlyRequestCap": "Most requests to X per calendar month (UTC); a run stops before crossing it. Empty: no limit. 0: send nothing.",
  "editorial.customTopics": "Extra editorial topics to suggest when the calendar has room, one per line: \"Cluster | Topic name\" (e.g. \"Kubernetes & EKS | Gateway API traffic splitting\") or just \"Topic name\".",
  "dataforseo.locationCode": "Market for volume and rankings: 2840 United States, 2356 India, 2826 United Kingdom, 2276 Germany.",
  "dataforseo.monthlyBudgetUsd": "Hard cap per calendar month (UTC), counted from the cost DataForSEO returns. 0 = buy nothing.",
  "dataforseo.keywordMetrics.maxKeywords": "Top Search Console queries by impressions (tracked keywords always included) that get volume and difficulty.",
  "dataforseo.keywordMetrics.refreshDays": "A query's metrics are bought again only after this many days.",
  "dataforseo.rankTracking.depth": "Results checked per tracked keyword; billed per 10. A keyword below this depth shows as not ranking.",
  "dataforseo.rankTracking.mobile": "Also check every tracked keyword on Google's mobile results. Each check is billed again, so this doubles the cost of rank tracking.",
  "dataforseo.backlinks.enabled": "The Backlinks API has its own DataForSEO subscription; switch on only once it is active.",
  "google.gscProperty": "sc-domain:example.com for a domain property, or the URL-prefix form with a trailing slash. Empty = SEO_GSC_PROPERTY.",
  "google.ga4PropertyId": "Numeric GA4 property id (Admin → Property details). Empty = SEO_GA4_PROPERTY_ID.",
  "google.urlInspection.dailyLimit": "Google allows 2,000 inspections per property per day; keep well below.",
  "google.pageSpeed.enabled": "Needs PAGESPEED_API_KEY in the site's Secret for field (CrUX) data at a useful quota.",
  "sync.trailingDays": "Recent days re-fetched on every sync: Search Console revises its last ~3 days.",
  "sync.retentionMonths": "Daily rows older than this are deleted. Year-over-year decay checks need at least 13.",
  "sync.staleAfterHours": "After this long without a good sync, pages show “stale” and SeoDataStale fires.",
  "sync.maxRequestsPerRun": "Hard cap on Google API calls per sync run.",
  "weights.searchOpportunity": "Demand involved (impressions, log-scaled).",
  "weights.rankingOpportunity": "How close the page is to a better result.",
  "weights.relevance": "How directly the site's own content is concerned.",
  "weights.qualityGap": "How far the current state is from good.",
  "weights.trend": "Size of a decline (decay).",
  "weights.effort": "Ease of the fix: cheap fixes score higher.",
  "thresholds.lowCtrMinImpressions": "A query needs at least this many impressions (28 days) before a low CTR counts.",
  "thresholds.lowCtrRatio": "Flag when CTR < expected CTR for the position × this ratio.",
  "thresholds.strikingPositionMin": "Striking-distance band: lowest average position.",
  "thresholds.strikingPositionMax": "Striking-distance band: highest average position.",
  "thresholds.decayMinClicks": "Pages need at least this many clicks in the earlier window to be checked for decay.",
  "thresholds.decayDropRatio": "A click drop of this share (0.3 = 30 %) counts as decay.",
  "thresholds.gapMinImpressions": "Minimum demand for a content-gap recommendation.",
  "thresholds.maxLinksPerPage": "Internal-link suggestions per article.",
  "thresholds.bandHigh": "Score at or above this is “high”.",
  "thresholds.bandMedium": "Score at or above this is “medium”.",
  "thresholds.brandTerms": "Queries containing these are excluded from low-CTR and gap rules.",
  "crawler.requestsPerSecond": "Politeness limit against your own site.",
  "drafts.maxRewriteRatio": "A draft may change at most this share of the article's text.",
  "llm.dailyRequestLimit": "Requests per day for the optional explanation model; 0 = none.",
  "thresholds.cornerstoneStaleDays": "A cornerstone article whose last substantive update is older than this many days is a reminder in Recommendations and in the weekly and monthly briefings. 0 = no reminders.",
  "links.cornerstoneBonus": "Priority added to a cornerstone article as a link target (relevance is 0–1; a series part adds 0.15, an orphan 0.10). Only targets that already pass the relevance cut-off and every limit are reordered. Empty = no bonus.",
};

/**
 * Fields with one editable home outside their area (owner spec, 15 Dec: every setting lives in exactly one place). The
 * area shows them read only with a link (SettingsForm), and saving the area keeps their stored value (settings.ts):
 * only their home, which saves them by their dotted path, changes them. Who receives the editorial emails is decided in
 * Email & notifications; the Reports and AI & drafts areas only turn those emails on or off.
 */
export const MOVED_FIELDS: Record<string, { href: string; where: string }> = {
  "reports.recipients": { href: settingsHref("email-sender", "notification-recipients"), where: "Settings → Email & notifications → Sender & notifications" },
  "drafts.digest.recipients": { href: settingsHref("email-sender", "notification-recipients"), where: "Settings → Email & notifications → Sender & notifications" },
};

/**
 * LiteLLM aliases (owner spec, 15 Dec: pages only pick a named model from the central list; D-110: which provider and
 * model answer is set in LiteLLM, never here). SettingsForm draws them as a pick from what LiteLLM lists.
 */
export const ALIAS_FIELDS = new Set<string>(["aiVisibility.aliases.claude", "aiVisibility.aliases.chatgpt", "aiVisibility.aliases.perplexity", "aiVisibility.aliases.gemini"]);

/** Number fields that may be left empty (null), each meaning what its help says ("empty = …"). */
export const OPTIONAL_NUMBERS = new Set<string>(["links.cornerstoneBonus", "x.hourUtc", "x.spikeRatio", "x.minPosts", "x.monthlyRequestCap"]);

export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

export function tabOf(section: string): string {
  return SETTINGS_TABS.find((t) => t.sections.includes(section))?.id ?? "other";
}

/** Dotted paths of every leaf (arrays are leaves). */
export function leafPaths(v: Json, prefix: string[] = []): string[] {
  if (v && typeof v === "object" && !Array.isArray(v)) return Object.entries(v).flatMap(([k, x]) => leafPaths(x, [...prefix, k]));
  return prefix.length ? [prefix.join(".")] : [];
}

export function getIn(v: Json, path: string): Json | undefined {
  let cur: Json | undefined = v;
  for (const k of path.split(".")) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, Json>)[k];
  }
  return cur;
}

const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Paths whose value differs between two documents. */
export function changedPaths(a: Json, b: Json): string[] {
  const paths = new Set([...leafPaths(a), ...leafPaths(b)]);
  return [...paths].filter((p) => !same(getIn(a, p), getIn(b, p))).sort();
}

/** "thresholds.lowCtrRatio: Number must be …" → { "thresholds.lowCtrRatio": ["Number must be …"] }. */
export function issuesByPath(issues: string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const i of issues) {
    const m = /^([\w.]+):\s*(.*)$/.exec(i);
    const key = m ? m[1]! : "";
    (out[key] ??= []).push(m ? m[2]! : i);
  }
  return out;
}
