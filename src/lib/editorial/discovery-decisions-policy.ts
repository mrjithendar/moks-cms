import { z } from "zod";

/**
 * KAN-169 (D-378): what became of each raw topic candidate of a discovery run, one decision per candidate, with the
 * rule that decided it. The seo-agent (find_content_topics.py DECISIONS) holds the same vocabulary. Pure: no database.
 *
 * - created: stored as a new topic (target: the topic id).
 * - merged_into: the same story as an open topic found before; that topic is updated (target: its id).
 * - duplicate_of: the same as another candidate of the run, by its words or its meaning (target: that candidate's key).
 * - seen_before: a topic or source items an earlier run (or this run already) recorded (target: the topic id, if any).
 * - already_covered: repeats an article published or scheduled, or an open calendar entry, or the site covers it.
 * - no_demand: a keyword with no measured search demand (detail: the metric and its value).
 * - unusable: no usable title.
 * - over_cap / source_error: part of the vocabulary; no rule produces them today (no per-run cap, and a failing source
 *   keeps what it already answered).
 */
export const DISCOVERY_DECISIONS = ["created", "merged_into", "duplicate_of", "seen_before", "already_covered", "no_demand", "unusable", "over_cap", "source_error"] as const;
export type DiscoveryDecision = (typeof DISCOVERY_DECISIONS)[number];

export const DISCOVERY_DECISION_LABELS: Record<DiscoveryDecision, string> = {
  created: "New topic",
  merged_into: "Merged into an open topic",
  duplicate_of: "Duplicate of another candidate",
  seen_before: "Seen before",
  already_covered: "Already covered",
  no_demand: "No search demand",
  unusable: "Unusable title",
  over_cap: "Over the run's cap",
  source_error: "Source error",
};

/** The rules, in words, for the reasons a person reads (an unknown rule is shown as it is). */
export const DISCOVERY_RULE_LABELS: Record<string, string> = {
  new_topic: "stored as a new topic",
  same_story_as_open_topic: "the same story as an open topic found before",
  found_in_earlier_run: "the same topic an earlier run found",
  repeated_in_run: "this run already stored the same topic",
  items_seen_before: "every item was seen and dropped before",
  same_fingerprint: "another run stored the same topic at the same time",
  published_or_scheduled: "repeats an article published or scheduled, or an open calendar entry",
  site_covers: "the site already covers it",
  same_search_intent: "asks the same as an article published or scheduled, or an open calendar entry (same search intent, other words)",
  exact_title: "the same words as another candidate",
  same_story_by_meaning: "the same story as another candidate, by meaning",
  search_volume: "no measured search volume",
  title_under_3_characters: "the title is shorter than 3 characters",
};

/** One decision as the callbacks receive it (candidateKey is the flow's key for the raw candidate in its run). */
export const discoveryDecisionSchema = z.object({
  candidateKey: z.string().trim().min(1).max(600),
  title: z.string().max(300).default(""),
  source: z.string().max(40).default(""),
  decision: z.enum(DISCOVERY_DECISIONS),
  rule: z.string().max(120).default(""),
  target: z.string().max(600).nullable().optional(),
  detail: z.record(z.string(), z.unknown()).default({}),
});
export type DiscoveryDecisionInput = z.output<typeof discoveryDecisionSchema>;

/** The discovery source a candidate's source kind belongs to (seo_discovery_sources), as the flow maps it. */
export const SOURCE_OF_KIND: Record<string, string> = { x_trend: "x", x_search: "x", dataforseo: "dataforseo", news: "news", gsc_gap: "gsc", content_idea: "ideas" };

/** Decisions per page in Calendar → Discovery. */
export const DECISIONS_PAGE_SIZE = 25;

/** A decision's reason in words, for a person (pure). */
export function decisionReason(d: { decision: DiscoveryDecision; rule: string; target: string | null; detail: Record<string, unknown> }): string {
  const rule = DISCOVERY_RULE_LABELS[d.rule] ?? d.rule.replace(/_/g, " ");
  const bits = [rule];
  if (d.decision === "no_demand" && typeof d.detail.value === "number") bits.push(`(${String(d.detail.metric ?? "volume").replace(/_/g, " ")} ${d.detail.value})`);
  if (d.decision === "duplicate_of" && typeof d.detail.similarity === "number") bits.push(`(similarity ${d.detail.similarity})`);
  if (d.decision === "already_covered" && d.target) bits.push(`(${d.target})`);
  return bits.filter(Boolean).join(" ");
}
