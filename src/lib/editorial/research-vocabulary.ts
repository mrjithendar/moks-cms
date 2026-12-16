/**
 * The Phase 07 evidence vocabulary as plain values, with no database or server import, so client components can use it
 * (D-361). research-briefs.ts re-exports both lists.
 */

/** Phase 07 (D-347): the priority order of evidence; a brief lists its sources in this order. */
export const SOURCE_TIERS = ["official_docs", "release_notes", "original_research", "publication", "internal_knowledge", "site_article", "other"] as const;
export type SourceTier = (typeof SOURCE_TIERS)[number];
/**
 * Phase 07: whether the text a research run retrieved supports a claim (seo-agent app/research_evidence.py). Since
 * KAN-161 "contradicted": the source states the same thing with the opposite meaning ("does not support"). Since
 * KAN-175 (D-380) "conflicting_sources": two sources the run read state it differently (the opposite meaning, another
 * value or another version); a person decides which is right.
 */
export const CLAIM_SUPPORT = ["supported", "contradicted", "conflicting_sources", "partial", "unsupported", "not_retrieved", "no_source"] as const;
export type ClaimSupport = (typeof CLAIM_SUPPORT)[number];
