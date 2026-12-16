## D-379 Source credibility scores, and evidence checks that fail closed (KAN-172, 2026-12-16)

- **Why.** Enterprise hardening requirement 04 (Jira KAN-172, epic KAN-158). Research ranked sources by tier (D-347)
  but every source that said a claim counted the same, so a content farm's page could verify a claim in an AI draft
  as well as the official documentation. Three gaps let unsupported claims through on master (b785126c):
  1. `attribute()` in `src/lib/editorial/research-briefs.ts` kept a claim verified when it had a source and no
     support record (`support === undefined`), the D-179 rule for callers from before D-347.
  2. `criticalBlockers()` counted only *failed* checks. An evidence check that could not be made (no result, or
     *unverified*) blocked readiness but not a person's approval with the quality gate off.
  3. Nothing scored how far a source can be trusted, so there was no minimum to apply.
- **What changed.**
  1. *Credibility score.* `seo-agent/app/research_evidence.py` `credibility()` gives each cited source a score from
     0 to 100: six factors, each from 0 to 1, times their weights (default tier 30, domain 10, version 10,
     freshness 10, retrieval 30, corroboration 10). Tier: official documentation and release notes 1, original
     research 0.85, technical publications 0.65, internal knowledge 0.6, this site's articles 0.5, any other page 0.1.
     Domain: 1 for official tiers or a host that names the topic's product (words of the title and target keyword);
     0.5 for this site's article or a topic that names none; else 0. Version: 0 when a claim cites the page for a
     version it does not document. Freshness: 0 stale, 1 dated and recent, 0.5 undated. Retrieval: 1 when the run read
     the page. Corroboration: other hosts that support the same claims less those that contradict them, two for full
     marks. Score = weighted sum rounded half up. Worked numbers: official documentation read 85, official
     documentation not read 55, a vendor site about the product 58, an unrelated page 48, a technical publication
     about 65. Deterministic: the stored factor points add up to the score.
  2. *Stored and logged.* Each source in the brief carries `credibility {score, factors, corroboratingHosts,
     contradictingHosts}`; `details.evidenceSummary.credibility` and the research step's run detail hold the
     distribution (min, median, max, buckets, below the minimum), and the run log line names it.
  3. *Settings.* Research checks gain `minCredibility` (0–100, default 60; 0 turns it off) and `credibilityWeights`
     (every factor, adding up to 100; null keeps the defaults), sent to the agent in `researchRules`. The agent
     validates them again and falls back to the defaults.
  4. *Quality gate.* `evidenceOf` (facts.ts) gives research and excerpt items their source's score; `judge`
     (claims.ts) does not let a crew draft's claim rest on items below the minimum: a claim stated only by such items
     is *unsupported*, high confidence, method `low_credibility`, with a reason naming the host, its score, the minimum
     and what to do. An item with no score (a brief from before this change) is not gated. A person's article is not
     gated. The claim evidence check counts these claims and says how to clear them.
  5. *Fail closed.* `attribute()` verifies a claim only with `support: "supported"`. `criticalBlockers()` treats an
     evidence check (claim evidence, research sources, factual evidence) with no result or an *unverified* result as
     critical unless the article is known to be a person's (the claim evidence check, or failing that the research
     sources check, records `aiDrafted`). When neither says, the article counts as a crew draft. Runs of the quality
     version before claim evidence existed keep the old rule.
  6. *Editor.* Research details list every scored source with its score and factor points, weakest first, the spread
     and how many are below the minimum; each source names its score inline.
- **Not changed.** No migration (the score lives in the brief's JSON columns), no new service, model call or LiteLLM
  change; the stored production settings are untouched (the default minimum applies until an owner changes it).
- **Regression dataset (D-400).** Governance cases 06, 08, 09 and 10 now list the other evidence checks as passed, so
  each still tests what its title says against a complete run; governance-11 (a crew draft whose evidence checks did
  not run is blocked) and governance-12 (a person's own article is not) cover the fail-closed rule.
- **Rollback.** Revert the PR. Briefs stored with scores keep an extra JSON key that older code drops on read.
