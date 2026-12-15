import type { Source } from "@/lib/seo-intel/calendar";

/**
 * The labels for where content came from, in one place for Calendar, Topics and Results (KAN-102).
 *
 * Two kinds of source exist:
 * - a calendar item's source (`Source`, from the brief's `source`, see sourceOf in seo-intel/calendar.ts);
 * - a topic's source kinds (`editorial_topic_sources.kind`): where topic discovery found it, or that a person or the
 *   calendar added it. A calendar item made from a topic has the source `discovery`; its topic keeps the kinds.
 */
export const CALENDAR_SOURCE_LABEL: Record<Source, string> = {
  measured: "Search Console",
  ml: "ML query clusters",
  analytics: "Google Analytics",
  x: "X topic spikes",
  ai: "Ask the Blog or Promotion",
  news: "News desk",
  discovery: "Topic discovery",
  editorial: "Editorial",
  manual: "Manual",
  git: "GitHub",
};

/** The Calendar list keeps the two AI sources apart (D-322; source-sql.ts `splitAi`). */
export const AI_SOURCE_LABEL: Record<string, string> = { ask: "Ask the Blog", promotion: "Promotion" };

export const TOPIC_SOURCE_LABEL: Record<string, string> = {
  manual: "Manual",
  calendar: "Calendar",
  git: "GitHub",
  x_trend: "X trend",
  x_search: "X.com",
  news: "News",
  gsc_gap: "Search Console gap",
  content_idea: "Ideas",
  dataforseo: "DataForSEO",
};

/**
 * The key a topic source is filtered and labelled by. A Git article's topic is linked to its calendar item (D-217), so
 * it is stored as kind `calendar` with ref `git`; Topics shows and filters it as "Pushed from Git" (D-221), like the
 * Calendar does.
 */
export const topicSourceKey = (s: { kind: string; ref?: string | null }): string => (s.kind === "calendar" && s.ref === "git" ? "git" : s.kind);

/**
 * A label for any source key, as Results shows them: a topic's kinds when it has a topic, otherwise the calendar
 * item's source. Topic kinds win where a key is in both (`news`, `manual`); an unknown key is shown as it is.
 */
export const sourceLabel = (k: string): string =>
  TOPIC_SOURCE_LABEL[k] ?? (CALENDAR_SOURCE_LABEL as Record<string, string>)[k] ?? AI_SOURCE_LABEL[k] ?? (k === "unknown" ? "Unknown" : k);
