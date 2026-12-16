import type { EvidenceRecord, ResearchBrief, ResearchClaim, ResearchSource, SourceCredibility } from "./research-briefs";
import { CLAIM_SUPPORT, type ClaimSupport, type SourceTier } from "./research-vocabulary";

/**
 * Phase 07 in the admin (D-361): the latest research brief of a calendar item as a person reads it, so the evidence a
 * draft rests on can be inspected, not only trusted. Pure functions over a stored brief (no database, no model call):
 * - an overview: the brief's status, audience, research questions, the evidence summary the research run computed,
 *   freshness warnings (stale sources, version mismatches, mixed versions), contradictions and unanswered questions;
 * - the claims, one page at a time, each with whether retrieved text supports it and the evidence records behind it
 *   (the excerpt the run retrieved, the source, its tier and version, when it was retrieved).
 * A brief stored before D-347 has no support check: its claims read "not assessed", never "supported".
 */

export type ClaimFilter = ClaimSupport | "unassessed" | "unverified";
export const CLAIM_FILTERS: readonly ClaimFilter[] = [...CLAIM_SUPPORT, "unassessed", "unverified"];

export const SUPPORT_LABELS: Record<ClaimSupport | "unassessed", string> = {
  supported: "Supported by retrieved text",
  contradicted: "Contradicted by the retrieved text",
  conflicting_sources: "Sources disagree",
  partial: "Partly supported",
  unsupported: "Not supported by the retrieved text",
  not_retrieved: "Source cited but not retrieved",
  no_source: "No source",
  unassessed: "Not assessed (older brief)",
};
export const FILTER_LABELS: Record<ClaimFilter, string> = { ...SUPPORT_LABELS, unverified: "Not verified (any reason)" };

export const TIER_LABELS: Record<SourceTier, string> = {
  official_docs: "Official documentation",
  release_notes: "Official release notes",
  original_research: "Original research",
  publication: "Technical publication",
  internal_knowledge: "Approved internal knowledge",
  site_article: "Article on this site",
  other: "Other source",
};

export type SourceView = { id: string; url: string; title: string; publisher: string; tier: SourceTier | null; version: string; publishedAt: string | null; stale: boolean; retrieved: boolean | null; credibility: SourceCredibility | null };
/** KAN-172 (D-379): the brief's source credibility scores; null on a brief stored before KAN-172. */
export type CredibilityOverview = { scored: number; min: number; median: number; max: number; minimum: number | null; belowMinimum: number; sources: SourceView[] };
/** The points each credibility factor can give, in the order the editor lists them, with the editor's words for each. */
export const CREDIBILITY_FACTOR_LABELS: Record<string, string> = { tier: "kind of source", domain: "about the product", version: "right version", freshness: "recent", retrieval: "read by the researcher", corroboration: "other sites agree" };
export type EvidenceView = Pick<EvidenceRecord, "id" | "status" | "excerpt" | "score" | "method" | "retrievedAt" | "version"> & { url: string; source: SourceView | null; versionMismatch: string | null; duplicateOf: string | null };
export type ClaimView = { id: string; claim: string; support: ClaimSupport | "unassessed"; verified: boolean; note: string; cited: SourceView[]; evidence: EvidenceView[] };
export type ClaimPage = { claims: ClaimView[]; total: number; offset: number; limit: number; filter: ClaimFilter | null };

export type ResearchOverview = {
  researchId: string;
  runId: string;
  status: ResearchBrief["status"];
  researchedAt: string;
  error: string | null;
  assessed: boolean;
  audience: string;
  searchIntent: string;
  researchQuestions: string[];
  claims: number;
  verified: number;
  counts: Record<ClaimFilter, number>;
  evidenceRecords: number;
  duplicateEvidenceRate: number | null;
  sources: number;
  sourcesByTier: { tier: SourceTier | null; count: number }[];
  staleSources: SourceView[];
  staleAfterMonths: number | null;
  credibility: CredibilityOverview | null;
  versionMismatches: { claimId: string; claim: string; note: string; source: SourceView | null }[];
  mixedVersions: string[];
  conflicts: ResearchBrief["conflicts"];
  gaps: string[];
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** A claim's support: what the research run found, or "unassessed" on a brief stored before D-347. */
export function claimSupport(c: Pick<ResearchClaim, "support">): ClaimSupport | "unassessed" {
  return c.support && (CLAIM_SUPPORT as readonly string[]).includes(c.support) ? c.support : "unassessed";
}

function sourceView(s: ResearchSource): SourceView {
  const score = num(s.credibility?.score);
  return { id: s.id, url: s.url, title: s.title || s.url, publisher: s.publisher, tier: s.tier ?? null, version: s.version ?? "", publishedAt: s.publishedAt, stale: s.stale === true, retrieved: s.retrieved ?? null, credibility: score === null || !s.credibility ? null : { ...s.credibility, score } };
}

/** KAN-172: the scored sources, weakest first, and their spread; the minimum is the one the research run applied. */
function credibilityOverview(brief: ResearchBrief, summary: Record<string, unknown>): CredibilityOverview | null {
  const scored = brief.sources.map(sourceView).filter((s) => s.credibility !== null);
  if (!scored.length) return null;
  const scores = scored.map((s) => s.credibility!.score).sort((a, b) => a - b);
  const mid = scores.length / 2;
  const median = scores.length % 2 ? scores[Math.floor(mid)]! : (scores[mid - 1]! + scores[mid]!) / 2;
  const minimum = num((summary.credibility as Record<string, unknown> | undefined)?.minimum);
  return {
    scored: scored.length,
    min: scores[0]!,
    median,
    max: scores[scores.length - 1]!,
    minimum,
    belowMinimum: minimum === null ? 0 : scores.filter((x) => x < minimum).length,
    sources: scored.sort((a, b) => a.credibility!.score - b.credibility!.score),
  };
}

function sourceIndex(brief: ResearchBrief) {
  const byId = new Map(brief.sources.map((s) => [s.id, sourceView(s)]));
  const byUrl = new Map(brief.sources.map((s) => [s.url, byId.get(s.id)!]));
  return (id: string | null | undefined, url?: string): SourceView | null => (id && byId.get(id)) || (url ? (byUrl.get(url) ?? null) : null);
}

function evidenceOf(brief: ResearchBrief): EvidenceRecord[] {
  return Array.isArray(brief.details?.evidence) ? brief.details.evidence.filter((e) => e && typeof e === "object" && typeof e.id === "string") : [];
}

function matches(c: ResearchClaim, f: ClaimFilter): boolean {
  if (f === "unverified") return !c.verified;
  return claimSupport(c) === f;
}

/** The brief's overview: everything but the claims' evidence, which is paged (claimPage). */
export function researchOverview(brief: ResearchBrief): ResearchOverview {
  const source = sourceIndex(brief);
  const d = brief.details ?? {};
  const summary = (d.evidenceSummary ?? {}) as Record<string, unknown>;
  const counts = Object.fromEntries(CLAIM_FILTERS.map((f) => [f, brief.claims.filter((c) => matches(c, f)).length])) as Record<ClaimFilter, number>;
  const tiers = new Map<SourceTier | null, number>();
  for (const s of brief.sources) tiers.set(s.tier ?? null, (tiers.get(s.tier ?? null) ?? 0) + 1);
  const order = (t: SourceTier | null) => (t ? Object.keys(TIER_LABELS).indexOf(t) : 99);
  const claimText = new Map(brief.claims.map((c) => [c.id, c.claim]));
  const fresh = d.freshness ?? {};
  const stale = new Map<string, SourceView>();
  for (const s of brief.sources) if (s.stale) stale.set(s.id, sourceView(s));
  for (const s of fresh.staleSources ?? []) {
    const v = source(s.sourceId, s.url);
    if (v && !stale.has(v.id)) stale.set(v.id, v);
  }
  return {
    researchId: brief.id,
    runId: brief.runId,
    status: brief.status,
    researchedAt: brief.researchedAt,
    error: brief.error,
    assessed: brief.claims.some((c) => c.support !== undefined) || evidenceOf(brief).length > 0,
    audience: str(d.audience),
    searchIntent: brief.searchIntent,
    researchQuestions: Array.isArray(d.researchQuestions) ? d.researchQuestions.filter((q): q is string => typeof q === "string" && q.trim() !== "") : [],
    claims: brief.claims.length,
    verified: brief.claims.filter((c) => c.verified).length,
    counts,
    evidenceRecords: num(summary.evidenceRecords) ?? evidenceOf(brief).length,
    duplicateEvidenceRate: num(summary.duplicateEvidenceRate),
    sources: brief.sources.length,
    sourcesByTier: [...tiers].map(([tier, count]) => ({ tier, count })).sort((a, b) => order(a.tier) - order(b.tier)),
    staleSources: [...stale.values()],
    staleAfterMonths: num(fresh.staleAfterMonths),
    credibility: credibilityOverview(brief, summary),
    versionMismatches: (fresh.versionMismatches ?? []).map((m) => ({ claimId: m.claimId, claim: claimText.get(m.claimId) ?? "", note: str(m.note), source: source(m.sourceId) })),
    mixedVersions: Array.isArray(fresh.mixedVersions) ? fresh.mixedVersions.filter((x): x is string => typeof x === "string") : [],
    conflicts: brief.conflicts,
    gaps: brief.gaps,
  };
}

export const CLAIM_PAGE_MAX = 50;

/** One page of the brief's claims (in the brief's order), each with its sources and evidence records. */
export function claimPage(brief: ResearchBrief, opts: { filter?: ClaimFilter | null; offset?: number; limit?: number } = {}): ClaimPage {
  const filter = opts.filter ?? null;
  const limit = Math.min(Math.max(1, Math.trunc(opts.limit ?? 20)), CLAIM_PAGE_MAX);
  const offset = Math.max(0, Math.trunc(opts.offset ?? 0));
  const source = sourceIndex(brief);
  const records = evidenceOf(brief);
  const byClaim = new Map<string, EvidenceRecord[]>();
  for (const r of records) byClaim.set(r.claimId, [...(byClaim.get(r.claimId) ?? []), r]);
  const all = filter ? brief.claims.filter((c) => matches(c, filter)) : brief.claims;
  const claims = all.slice(offset, offset + limit).map((c): ClaimView => {
    const own = byClaim.get(c.id) ?? (c.evidenceIds?.length ? records.filter((r) => c.evidenceIds!.includes(r.id)) : []);
    const citedIds = c.citedSourceIds ?? c.sourceIds;
    return {
      id: c.id,
      claim: c.claim,
      support: claimSupport(c),
      verified: c.verified,
      note: c.note,
      cited: citedIds.map((id) => source(id)).filter((s): s is SourceView => s !== null),
      evidence: own.map((r) => ({
        id: r.id,
        status: r.status,
        excerpt: str(r.excerpt),
        score: num(r.score),
        method: str(r.method),
        retrievedAt: r.retrievedAt ?? null,
        version: str(r.version),
        url: str(r.url),
        source: source(r.sourceId, r.url),
        versionMismatch: r.versionMismatch ? str(r.versionMismatch) : null,
        duplicateOf: r.duplicateOf ? str(r.duplicateOf) : null,
      })),
    };
  });
  return { claims, total: all.length, offset, limit, filter };
}

/** An address that is safe to link: an http(s) URL or a path on this site. Anything else is shown as text. */
export function linkable(url: string): string | null {
  if (url.startsWith("/") && !url.startsWith("//")) return url;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}
