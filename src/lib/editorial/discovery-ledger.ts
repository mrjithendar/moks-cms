import { z } from "zod";
import { DISCOVERY_DECISIONS } from "./discovery-decisions-policy";
import { DISCOVERY_SOURCES } from "./discovery-policy";

/**
 * The discovery run ledger (Phase 04): what one find_content_topics_flow run did beyond its funnel, as the flow
 * records it (seo-agent find_content_topics.py ledger_of) on its flow run and, when it asked a source, its sync record.
 * Sources on, due, asked and skipped (each skip with its reason), what the content sources gave in the run, what the
 * priced providers reported costing (never estimated), why anything failed, and how many raw candidates the funnel
 * cannot place. Runs from before Phase 04 have none. Pure: no database.
 */

const source = z.enum(DISCOVERY_SOURCES);
const count = z.number().int().min(0).default(0);

export const discoveryLedgerSchema = z.object({
  forced: z.boolean().default(false),
  sourcesEnabled: z.array(source).default([]),
  sourcesDue: z.array(source).default([]),
  sourcesAsked: z.array(source).default([]),
  sourcesSkipped: z.partialRecord(source, z.string().max(600)).default({}),
  /** The sum of `costs`; null when no priced provider was asked (or none reported a cost). */
  costUsd: z.number().min(0).nullable().default(null),
  costs: z.record(z.string().max(40), z.number().min(0)).default({}),
  failures: z.partialRecord(source, z.string().max(300)).default({}),
  errors: z.array(z.string().max(300)).max(5).default([]),
  /**
   * Raw candidates with no recorded outcome; 0 when every candidate is placed. Signed since KAN-169 (D-378): a negative
   * number means candidates counted twice, shown rather than clamped to 0.
   */
  unaccounted: z.number().int().default(0),
  /** KAN-169: how many raw candidates got each decision (seo_discovery_decisions holds each one for 30 days). */
  decisions: z.partialRecord(z.enum(DISCOVERY_DECISIONS), count).optional(),
  /** KAN-169: whether every raw candidate has exactly one decision; a run that fails it is an accounting error. */
  accounting: z.object({ ok: z.boolean(), problems: z.array(z.string().max(300)).max(5).default([]) }).optional(),
  /** KAN-169: for a run that made no new topic, why each source gave none, in words. */
  zeroResult: z.partialRecord(source, z.string().max(600)).optional(),
  /** The content sources in this run (absent when no source was due for fetching). */
  news: z
    .object({ fetched: count, new: count, notModified: count, skippedInterval: count, sourceErrors: count, robotsBlocked: count })
    .optional(),
});
export type DiscoveryLedger = z.infer<typeof discoveryLedgerSchema>;

/** The first ledger the records hold (a sync record's detail, a flow run's result), or null for runs from before. Pure. */
export function ledgerOf(...records: (Record<string, unknown> | null | undefined)[]): DiscoveryLedger | null {
  for (const rec of records) {
    if (!rec?.ledger) continue;
    const r = discoveryLedgerSchema.safeParse(rec.ledger);
    if (r.success) return r.data;
  }
  return null;
}

const usd = (n: number) => `$${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The ledger in one or two plain sentences for a run's explanation: content sources (read, new, unchanged, refused by
 * robots.txt, failing), provider cost, and raw candidates with no outcome. Empty when there is nothing to add. Pure.
 */
export function ledgerSentence(l: DiscoveryLedger | null): string {
  if (!l) return "";
  const parts: string[] = [];
  const n = l.news;
  if (n && (n.fetched || n.notModified || n.sourceErrors)) {
    const bits = [`${plural(n.fetched, "item")} read`, `${n.new} new`];
    if (n.notModified) bits.push(`${plural(n.notModified, "feed")} unchanged`);
    if (n.robotsBlocked) bits.push(`${plural(n.robotsBlocked, "feed")} refused by robots.txt`);
    const otherErrors = n.sourceErrors - n.robotsBlocked;
    if (otherErrors > 0) bits.push(`${plural(otherErrors, "feed")} failing`);
    parts.push(`Content sources: ${bits.join(", ")}.`);
  }
  if (l.costUsd !== null && l.costUsd > 0) parts.push(`Provider cost ${usd(l.costUsd)}.`);
  if (l.unaccounted > 0) parts.push(`${plural(l.unaccounted, "candidate")} with no recorded outcome (unaccounted).`);
  if (l.unaccounted < 0) parts.push(`${plural(-l.unaccounted, "candidate")} counted twice in the funnel.`);
  if (l.accounting && !l.accounting.ok) parts.push(`Accounting error: ${l.accounting.problems.join("; ") || "the decisions do not add up"}.`);
  return parts.join(" ");
}

/**
 * KAN-169: why a run that made no new topic got nothing from each source, as "Source: reason" lines in the order of
 * the sources (off, not due, provider limit, failed, returned nothing, or found candidates that were all filtered).
 * Empty for a run that made topics or recorded no reasons. Pure.
 */
export function zeroResultLines(l: DiscoveryLedger | null, labels: Record<string, string>): string[] {
  if (!l?.zeroResult) return [];
  return DISCOVERY_SOURCES.filter((k) => l.zeroResult?.[k]).map((k) => `${labels[k] ?? k}: ${l.zeroResult![k]}`);
}
