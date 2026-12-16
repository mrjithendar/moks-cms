/**
 * KAN-163 (docs/seo/decisions/D-386-content-decisions.md): one content decision for every topic and every published
 * article, from one vocabulary, decided by deterministic rules from what is already measured. Pure: no database, no
 * model, no clock (the caller passes `now`), so the same inputs always give the same decision and reason.
 *
 *   create  - write a new article (a validated topic with no article answering it)
 *   update  - change an existing article (correct, re-verify, retitle, link) without making it longer
 *   merge   - two pieces answer the same question; combine them (proposal only: a person confirms)
 *   expand  - the article is close to the top results; make it deeper
 *   refresh - the article is losing clicks or is old; bring it up to date
 *   retire  - stop pursuing it (proposal only for an article: a person confirms; nothing is unpublished or redirected)
 *
 * The existing labels keep their meaning and their stored values (backward compatible); each maps onto one decision:
 * validation.ts `Outcome`, opportunity.ts `TOPIC_OUTCOMES`, outcome-actions.ts `OUTCOME_ACTIONS`, maintenance.ts
 * `MAINTENANCE_STATUSES` and seo-agent topic_ranking.py `STRATEGIES` (its `decision_of` mirrors `fromStrategy`).
 */
import type { Outcome } from "./validation";
import type { TopicOutcome } from "./opportunity";
import type { OutcomeActionKind, Overlap } from "./outcome-actions";
import { MIN_SHARED_QUERIES, suggestOutcomeAction } from "./outcome-actions";
import type { MaintenanceStatus } from "./maintenance";
import type { OutcomeWindow } from "./feedback";

export const CONTENT_DECISIONS = ["create", "update", "merge", "expand", "refresh", "retire"] as const;
export type ContentDecision = (typeof CONTENT_DECISIONS)[number];
export const DECISION_VERSION = "decision-v1";

export const DECISION_LABELS: Record<ContentDecision, string> = {
  create: "Create",
  update: "Update",
  merge: "Merge",
  expand: "Expand",
  refresh: "Refresh",
  retire: "Retire",
};

/** Decisions that change or remove what readers already find: a person confirms them, nothing happens automatically. */
export const NEEDS_CONFIRMATION: ReadonlySet<ContentDecision> = new Set(["merge", "retire"]);

export const isContentDecision = (v: unknown): v is ContentDecision => typeof v === "string" && (CONTENT_DECISIONS as readonly string[]).includes(v);

// --- Mapping from the existing labels (each value maps to exactly one decision, or to none when nothing is decided) --

/** validation.ts: a topic's Search Console verdict. */
export const FROM_VALIDATION_OUTCOME: Record<Outcome, ContentDecision> = {
  valid: "create",
  update_existing: "update",
  technical: "merge",
  rejected: "retire",
};

/** opportunity.ts: where a discovered topic ended up. new and failed decide nothing yet. */
export const FROM_TOPIC_OUTCOME: Record<TopicOutcome, ContentDecision | null> = {
  new: null,
  valid: "create",
  invalid: "retire",
  held: "create",
  failed: null,
  merged: "merge",
  refresh: "update",
};

/** outcome-actions.ts: the Results page's suggested next step for a published article. */
export const FROM_OUTCOME_ACTION: Record<OutcomeActionKind, ContentDecision> = {
  consolidate: "merge",
  refresh: "refresh",
  review_intent: "update",
  improve_article: "expand",
  add_internal_links: "update",
};

/** maintenance.ts: a published article's maintenance status. current and verification_due decide nothing. */
export const FROM_MAINTENANCE_STATUS: Record<MaintenanceStatus, ContentDecision | null> = {
  current: null,
  verification_due: null,
  potentially_outdated: "update",
  broken_example: "update",
  documentation_changed: "update",
  refresh_recommended: "refresh",
  correction_proposed: "update",
  awaiting_approval: "update",
};

/** seo-agent topic_ranking.py STRATEGIES: a ranked topic's strategy. Must match `decision_of` there (parity test). */
export const FROM_STRATEGY: Record<string, ContentDecision> = {
  breaking_news: "create",
  content_refresh: "update",
  product_announcement: "create",
  technical_tutorial: "create",
  cluster_completion: "create",
  evergreen: "create",
};

// --- The decision record ---------------------------------------------------------------------------------------------

export type DecisionInputs = Record<string, string | number | boolean | null>;

export type Decision = {
  decision: ContentDecision;
  /** One plain sentence a person reads in the Calendar. */
  reason: string;
  /** The rule that fired (stable key, for counts and tests). */
  rule: string;
  /** What the rule read, so the reason can be checked. */
  inputs: DecisionInputs;
  version: string;
  /** True for merge and retire: proposal only, an admin confirms. */
  needsConfirmation: boolean;
};

const make = (decision: ContentDecision, rule: string, reason: string, inputs: DecisionInputs): Decision => ({
  decision,
  reason: reason.slice(0, 600),
  rule,
  inputs,
  version: DECISION_VERSION,
  needsConfirmation: NEEDS_CONFIRMATION.has(decision),
});

// --- Topics -------------------------------------------------------------------------------------------------------------

export type TopicDecisionInput = {
  /** seo_topic_candidates.status after validation. */
  status: string;
  /** seo_topic_candidates.validation_status after validation. */
  validationStatus: string;
  /** The Search Console verdict (validation.ts), when one was made. */
  verdict?: Outcome | null;
  /** Merged into an open topic or calendar entry. */
  merged?: boolean;
  /** KAN-160 intent overlap stored on the topic. */
  intentOverlap?: { outcome: "update_existing" | "merge" | "kept"; score?: number | null } | null;
  /** Where a routed topic's suggestion went. */
  routedTo?: string | null;
};

/** A topic's decision after validation; null while nothing is decided (not judged yet, or validation failed). */
export function decideTopic(t: TopicDecisionInput): Decision | null {
  const inputs: DecisionInputs = {
    status: t.status,
    validationStatus: t.validationStatus,
    verdict: t.verdict ?? null,
    merged: !!t.merged,
    intentOverlap: t.intentOverlap?.outcome ?? null,
    intentScore: t.intentOverlap?.score ?? null,
  };
  if (t.merged || t.intentOverlap?.outcome === "merge")
    return make("merge", "topic_merged", "Another open topic or calendar entry already asks the same question, so this one was folded into it.", inputs);
  if (t.status === "routed" && (t.routedTo === "technical" || t.verdict === "technical"))
    return make("merge", "topic_competing_articles", "Your articles already compete for this search; combining them is proposed in Technical SEO, and a person decides.", inputs);
  if (t.status === "routed")
    return make("update", "topic_existing_article", "An existing article already answers this; updating it is suggested in Content audit instead of writing a new one.", inputs);
  if (t.validationStatus === "valid" || t.validationStatus === "held" || t.status === "scheduled") {
    const kept = t.intentOverlap?.outcome === "kept";
    return make(
      "create",
      kept ? "topic_kept_overlap" : "topic_valid",
      kept ? "A new article, kept because you added it yourself, though it overlaps an existing one: check before writing." : t.validationStatus === "held" ? "Looks worth a new article, but there was not enough evidence yet; it is looked at again." : "No article answers this yet and it passed validation, so a new article is planned.",
      inputs,
    );
  }
  if (t.verdict === "update_existing" || t.intentOverlap?.outcome === "update_existing")
    return make("update", "topic_existing_article", "An existing article already answers this; update it instead of writing a new one.", inputs);
  if (t.status === "rejected" || t.validationStatus === "invalid" || t.verdict === "rejected")
    return make("retire", "topic_rejected", "Not pursued: it did not pass validation. Nothing published is affected.", inputs);
  return null;
}

// --- Articles -----------------------------------------------------------------------------------------------------------

/** An article is old enough to be checked for staleness after this many days. */
export const STALE_DAYS = 365;
/** At most this many clicks in the latest measured window counts as no demand (for a retire proposal). */
export const NO_DEMAND_CLICKS = 0;
export const NO_DEMAND_IMPRESSIONS = 50;

export type ArticleDecisionInput = {
  collection: string | null;
  publishedAt: string;
  d28: OutcomeWindow | null;
  d56: OutcomeWindow | null;
  d90: OutcomeWindow | null;
  overlap?: Overlap | null;
  maintenance?: MaintenanceStatus | null;
  /** Failed checks from the last verification (examples, links, facts); 0 when it passed, null when never checked. */
  verificationFailures?: number | null;
  /**
   * Sites linking to this article. Null when unknown: the site's backlink data is site-wide, not per article, so an
   * article is never proposed for retirement unless it is known to have none.
   */
  referringDomains?: number | null;
};

const ageDays = (publishedAt: string, now: Date) => Math.max(0, Math.floor((now.getTime() - new Date(publishedAt).getTime()) / 86_400_000));

/**
 * A published article's decision, first rule that applies wins (the order is the priority). Null when it needs
 * nothing (keep as it is). Retire is only ever a proposal, and never for an article that other sites link to or whose
 * links are unknown: a decayed article with backlinks is refreshed instead.
 */
export function decideArticle(a: ArticleDecisionInput, now: Date): Decision | null {
  const age = ageDays(a.publishedAt, now);
  const latest = a.d90 ?? a.d28 ?? null;
  const kept = a.d28 && a.d56 && a.d28.clicks > 0 ? a.d56.clicks / a.d28.clicks : null;
  const inputs: DecisionInputs = {
    ageDays: age,
    collection: a.collection,
    clicks28: a.d28?.clicks ?? null,
    clicks56: a.d56?.clicks ?? null,
    clicksKept: kept === null ? null : Math.round(kept * 100) / 100,
    latestClicks: latest?.clicks ?? null,
    latestImpressions: latest?.impressions ?? null,
    latestPosition: latest?.position ?? null,
    sharedQueries: a.overlap?.sharedQueries ?? null,
    maintenance: a.maintenance ?? null,
    verificationFailures: a.verificationFailures ?? null,
    referringDomains: a.referringDomains ?? null,
  };
  const m = a.maintenance ?? null;
  // 1. Verification failures: the article says something wrong now; fix it first, whatever the traffic.
  if ((a.verificationFailures ?? 0) > 0 || m === "broken_example" || m === "correction_proposed" || m === "awaiting_approval")
    return make("update", "article_verification_failed", `Verification found ${a.verificationFailures ? `${a.verificationFailures} failed check${a.verificationFailures === 1 ? "" : "s"}` : "a problem"} (${m ?? "checks"}); correct the article.`, inputs);
  if (m === "documentation_changed" || m === "potentially_outdated")
    return make("update", "article_outdated", "The documentation or versions it relies on changed since it was written; update the affected parts.", inputs);
  // 2. Two articles answer the same searches: combine them (proposal).
  if (a.overlap && a.overlap.sharedQueries >= MIN_SHARED_QUERIES)
    return make("merge", "article_overlap", `Shares ${a.overlap.sharedQueries} search queries with ${a.overlap.otherTitle ? `“${a.overlap.otherTitle}”` : "another article"}; merging them is proposed and a person decides.`, inputs);
  // 3. Old, not news, and nobody finds it: retire only when it is known to have no links in; otherwise refresh.
  const noDemand = latest !== null && latest.clicks <= NO_DEMAND_CLICKS && latest.impressions < NO_DEMAND_IMPRESSIONS;
  if (a.collection !== "news" && age >= STALE_DAYS && noDemand) {
    if (a.referringDomains === 0)
      return make("retire", "article_no_demand", `Over a year old with ${latest!.clicks} clicks and ${latest!.impressions} impressions and no sites linking to it; retiring it is proposed and a person decides. Nothing is unpublished automatically.`, inputs);
    return make(
      "refresh",
      a.referringDomains ? "article_no_demand_backlinks" : "article_no_demand_links_unknown",
      a.referringDomains
        ? `Little search demand now, but ${a.referringDomains} sites link to it, so it is refreshed rather than retired.`
        : "Little search demand now; links to it are not measured per article, so it is refreshed rather than retired.",
      inputs,
    );
  }
  // 4. Losing clicks (the Results page's decay rule), or the maintenance scan recommends a refresh.
  const action = a.d28 ? suggestOutcomeAction({ collection: a.collection, d28: a.d28, d56: a.d56, d90: a.d90 }, null) : null;
  if (action?.action === "refresh")
    return make("refresh", "article_decay", `${action.reason}${a.referringDomains ? ` ${a.referringDomains} sites link to it, so it is worth keeping current.` : ""}`, inputs);
  if (m === "refresh_recommended") return make("refresh", "article_refresh_recommended", "The maintenance scan recommends a refresh.", inputs);
  // 5. The Results page's other suggestions.
  if (action) return make(FROM_OUTCOME_ACTION[action.action], `article_${action.action}`, action.reason, inputs);
  // 6. Old evergreen content with no other signal.
  if (a.collection !== "news" && age >= STALE_DAYS && latest)
    return make("refresh", "article_stale", `Published ${age} days ago; check it is still current.`, inputs);
  return null;
}

/** For the metrics and the MCP read: the decision of a stored row, or null when the stored value is not one. */
export function storedDecision(v: unknown): ContentDecision | null {
  return isContentDecision(v) ? v : null;
}
