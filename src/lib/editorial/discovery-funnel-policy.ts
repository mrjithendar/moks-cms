import { z } from "zod";

/**
 * The discovery funnel (D-304, KAN-12): where every candidate of a topic discovery run went, with no server dependencies
 * so tests and the page can use it.
 *
 * find_content_topics_flow counts its own part (seo-agent app/flows/find_content_topics.py funnel_of) and sends it to
 * POST /editorial/discovery/finish, which keeps it on the run's seo_sync_jobs row (detail.funnel):
 *
 *   raw = unusable + noDemand + exactDuplicates + semanticDuplicates + seenBefore + alreadyCovered + created
 *
 * What happened to the run's new topics after that (validation, scheduling) is not counted by the flow: it is read
 * from the topics themselves (seo_topic_candidates.first_run_id = the run), so it is always current. `bucketOf` puts
 * each topic in exactly one outcome.
 */

const count = z.number().int().min(0).default(0);
export const discoveryFunnelSchema = z.object({
  raw: count,
  /** No usable title (under three characters once cleaned). */
  unusable: count,
  /** DataForSEO keyword ideas with no search volume. */
  noDemand: count,
  /** The same words as another candidate of this run. */
  exactDuplicates: count,
  /** The same story by meaning (the embeddings model's own cutoff) as another candidate of this run. */
  semanticDuplicates: count,
  /** Of the stored topics, those the flow matched by meaning to an open topic from an earlier run (part of seenBefore). */
  mergedIntoOpen: count,
  /** Topics sent to the web app after merging. */
  stored: count,
  /** Updated a topic found in an earlier run, repeated one of this run, or every item of it was seen before. */
  seenBefore: count,
  /** Repeats an article published or scheduled, or an open calendar entry, or the site already covers it. */
  alreadyCovered: count,
  alreadyPublished: count,
  siteCovers: count,
  /** New topics, waiting for validation. */
  created: count,
  /** Up to 20 already-covered topics with the reason (the rest are under Topics → Invalid). */
  drops: z.array(z.object({ title: z.string().max(300), reason: z.string().max(300) })).max(20).default([]),
});
export type DiscoveryFunnel = z.output<typeof discoveryFunnelSchema>;

/** The steps before validation, in the order the flow takes them, with the page's words. */
export const FUNNEL_STEPS = [
  { key: "unusable", label: "No usable title", help: "Empty or too short once cleaned." },
  { key: "noDemand", label: "No search demand", help: "DataForSEO keyword ideas with no search volume." },
  { key: "exactDuplicates", label: "Exact duplicates", help: "The same words as another candidate in this run." },
  { key: "semanticDuplicates", label: "Semantic duplicates", help: "The same story by meaning as another candidate in this run." },
  { key: "seenBefore", label: "Seen before", help: "Joined to a topic found in an earlier run (its signals were refreshed), or every item of it was seen before." },
  { key: "alreadyCovered", label: "Already covered", help: "Repeats a published or scheduled article or a calendar entry, or the site already covers it (kept under Topics → Invalid)." },
  { key: "created", label: "New topics", help: "Stored and sent to validation." },
] as const satisfies readonly { key: keyof DiscoveryFunnel; label: string; help: string }[];

/** Whether the run's numbers add up: every raw candidate is in exactly one step. Pure. */
export function reconcile(f: DiscoveryFunnel): { accounted: number; unaccounted: number } {
  const accounted = FUNNEL_STEPS.reduce((n, s) => n + Number(f[s.key] ?? 0), 0);
  return { accounted, unaccounted: f.raw - accounted };
}

/** The sum of several runs' funnels (drops are left out). Pure. */
export function sumFunnels(fs: DiscoveryFunnel[]): DiscoveryFunnel {
  const out = discoveryFunnelSchema.parse({});
  for (const f of fs) for (const k of Object.keys(out) as (keyof DiscoveryFunnel)[]) if (k !== "drops") (out[k] as number) += Number(f[k] ?? 0);
  return out;
}

/**
 * A topic the validator rejected is counted as irrelevant (not as failed validation) when its relevance or audience
 * relevance score, the Editorial Strategist's own, is below this. Discovery itself drops nothing for relevance.
 */
export const IRRELEVANT_BELOW = 0.5;

export const OUTCOME_BUCKETS = [
  { key: "waiting", label: "Waiting for validation", help: "Not validated yet." },
  { key: "validation_error", label: "Validation errors", help: "The validation run failed; it is retried with a back-off." },
  { key: "needs_review", label: "Needs review", help: "The validator could not decide (held). Look at it under Topics → Held." },
  { key: "irrelevant", label: "Irrelevant", help: `Rejected by the validator with a relevance score under ${IRRELEVANT_BELOW}.` },
  { key: "failed_validation", label: "Failed validation", help: "Rejected by the validator for another reason (demand, an article already ranking, not worth an article)." },
  { key: "routed", label: "Sent to an existing article", help: "An article of yours already covers it: a suggestion to update that article was made instead." },
  { key: "rejected", label: "Rejected by a person", help: "Rejected under Topics." },
  { key: "scheduled", label: "Scheduled", help: "On the editorial calendar (planned, drafting, in review or published)." },
  { key: "valid_backlog", label: "Remaining valid backlog", help: "Valid and waiting for a calendar slot." },
  { key: "expired", label: "Expired", help: "Not scheduled while it was still fresh." },
  { key: "removed", label: "Deleted", help: "Deleted or put in the trash by a person." },
] as const;
export type OutcomeBucket = (typeof OUTCOME_BUCKETS)[number]["key"];

export type ValidationCheck = { key: string; result: string; detail?: string };
export type FunnelTopic = {
  id: string;
  title: string;
  status: string;
  validationStatus: string;
  scores: Record<string, number> | null;
  checks: ValidationCheck[];
  explanation: string | null;
  evidence: { url: string; title?: string }[];
};

/** The lowest of the validator's relevance and audience relevance scores, when it gave either. Pure. */
export function relevanceOf(scores: Record<string, unknown> | null | undefined): number | null {
  const xs = ["relevance", "audience_relevance"].map((k) => scores?.[k]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return xs.length ? Math.min(...xs) : null;
}

/** Where one of a run's new topics is now: exactly one outcome. Pure. */
export function bucketOf(t: Pick<FunnelTopic, "status" | "validationStatus" | "scores">): OutcomeBucket {
  if (t.status === "deleted" || t.status === "trashed") return "removed";
  if (t.status === "scheduled" || t.status === "archived") return "scheduled";
  if (t.status === "routed") return "routed";
  if (t.status === "expired") return "expired";
  if (t.validationStatus === "invalid") {
    const r = relevanceOf(t.scores);
    return r !== null && r < IRRELEVANT_BELOW ? "irrelevant" : "failed_validation";
  }
  if (t.status === "rejected") return "rejected";
  if (t.validationStatus === "valid") return "valid_backlog";
  if (t.validationStatus === "held") return "needs_review";
  if (t.validationStatus === "failed") return "validation_error";
  return "waiting";
}

/** Topics that passed validation (the user's "valid topics"): scheduled, still waiting for a slot, or expired unscheduled. */
export const VALID_BUCKETS: ReadonlySet<OutcomeBucket> = new Set(["scheduled", "valid_backlog", "expired"]);

export const REASONS = {
  irrelevant: "Not relevant to your readers",
  already_ranks: "An article of yours already ranks for it",
  low_demand: "Too little search demand",
  routed: "An existing article covers it",
  undecided: "The validator could not decide",
  not_worth: "The validator found it not worth an article",
  validation_error: "Validation failed to run",
} as const;
export type ReasonKey = keyof typeof REASONS;

/** Why a topic did not get through validation, as one reason (null for one that did or is waiting). Pure. */
export function reasonOf(t: FunnelTopic): ReasonKey | null {
  const b = bucketOf(t);
  if (b === "irrelevant") return "irrelevant";
  if (b === "routed") return "routed";
  if (b === "needs_review") return "undecided";
  if (b === "validation_error") return "validation_error";
  if (b !== "failed_validation") return null;
  const failed = new Set(t.checks.filter((c) => c.result === "fail").map((c) => c.key));
  if (failed.has("search_console")) return "already_ranks";
  if (failed.has("demand")) return "low_demand";
  return "not_worth";
}

export type ReasonGroup = { key: ReasonKey; label: string; count: number; examples: { id: string; title: string; explanation: string | null; evidence: { url: string; title?: string }[] }[] };

/** The reasons topics did not get through, most frequent first, each with up to `examples` topics and their evidence. Pure. */
export function groupReasons(topics: FunnelTopic[], examples = 3): ReasonGroup[] {
  const by = new Map<ReasonKey, ReasonGroup>();
  for (const t of topics) {
    const key = reasonOf(t);
    if (!key) continue;
    const g = by.get(key) ?? { key, label: REASONS[key], count: 0, examples: [] };
    g.count++;
    if (g.examples.length < examples) g.examples.push({ id: t.id, title: t.title, explanation: t.explanation ? t.explanation.slice(0, 400) : null, evidence: t.evidence.filter((e) => /^https?:\/\//.test(e.url)).slice(0, 3) });
    by.set(key, g);
  }
  return [...by.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Counts per outcome (every bucket present, 0 when none). Pure. */
export function outcomeCounts(topics: Pick<FunnelTopic, "status" | "validationStatus" | "scores">[]): Record<OutcomeBucket, number> {
  const out = Object.fromEntries(OUTCOME_BUCKETS.map((b) => [b.key, 0])) as Record<OutcomeBucket, number>;
  for (const t of topics) out[bucketOf(t)]++;
  return out;
}

/**
 * The owner's discovery architecture (KAN-12), stage by stage, and what in moks-cms does it. `state` is live, partial
 * (part of the stage runs) or missing (no data source yet). Discovery sources' last outcome is shown beside them.
 */
export const ARCHITECTURE = [
  { stage: "Search Console and GA4", state: "partial", sources: ["gsc"], does: "Search Console gaps feed discovery. GA4 is read only for performance feedback (Results), not to find topics." },
  { stage: "News RSS and X", state: "live", sources: ["news", "x"], does: "Content sources (RSS and news) and X searches, post counts and trends." },
  { stage: "Competitor intelligence", state: "missing", sources: [], does: "No source yet: nothing reads competitors' new pages or rankings to suggest topics." },
  { stage: "Keyword research", state: "live", sources: ["dataforseo"], does: "DataForSEO keyword ideas for your seed keywords, with search volume." },
  { stage: "Existing content and reader questions", state: "partial", sources: ["ideas"], does: "Content ideas from your existing content feed discovery. Reader questions (Ask the Blog, comments) are not read yet." },
  { stage: "Deduplication", state: "live", sources: [], does: "Exact words, then meaning (embeddings), then against open topics and published articles." },
  { stage: "Search intent and relevance", state: "live", sources: [], does: "Judged by the Editorial Strategist during validation (relevance, audience relevance, search intent scores)." },
  { stage: "Opportunity scoring", state: "live", sources: [], does: "Schedule topics ranks valid topics with fixed weights (SEO opportunity, trending, audience relevance, freshness, intent, priority)." },
  { stage: "Validation", state: "live", sources: [], does: "Valid, held (needs review) or invalid, with the reason and evidence." },
  { stage: "Performance feedback", state: "live", sources: [], does: "Calendar articles are measured at 7, 28 and 56 days; the topic model learns from them (Results)." },
] as const satisfies readonly { stage: string; state: "live" | "partial" | "missing"; sources: readonly string[]; does: string }[];
