## Phase 11: claim-to-evidence quality checks (D-350, 2026-12-16)

- **What changed.** Every material factual claim in an article (figures, counts, versions, dated events, production
  use, first-hand results) is matched against the evidence on record (Lab output, retrieved source excerpts, research
  quotes, the author's notes), classified Supported, Contradicted, Unsupported, Outdated, Opinion or Requires human
  review, and stored per check run with its evidence, source, version and confidence. No model decides a verdict. In a
  crew draft, a claim that is not supported holds approval until it is backed, fixed or accepted by an admin; in an
  article a person wrote it is listed and warns. Seven rule checks (check version `quality-v2`): claim evidence,
  citation validity, execution evidence, software versions, broken references, accessibility, content freshness.
  Critical failures (claims, citations, Lab output, versions, factual evidence) refuse approval in both approval paths
  and hold publishing even with Quality review off; the score is shown beside them and never lifts one. With the gate
  off, the rules' critical blockers are still read before the automation schedules or publishes. Calendar record: critical failures, score, and a Claims and
  evidence card (filter, server paging, Accept, Reject, Clear, Rewrite a section); post editor: a one-box summary.
- **Migration.** `0101_quality_claims.sql` (two new tables, cascade with run or post); rollback
  `src/db/rollback/0101_quality_claims.down.sql`.
- **Files.** `src/lib/editorial/quality/{claims,claim-review}.ts` (new), `{checks,types,facts,store,service,gate,approve,report}.ts`,
  `src/lib/editorial/{pipeline,eligibility,publication}.ts`, `src/app/api/admin/editorial/quality/[id]/claims/route.ts`
  (new), `src/components/editorial/{ClaimEvidence,QualityPanel}.tsx`, `src/app/admin/posts/[id]/{page,QualitySummary}.tsx`,
  `src/lib/user-guide.ts`, `scripts/quality-baseline.ts` (new), `docs/quality/baseline/` (new),
  `seo-agent/tests/fixtures/claim_patterns.json` and `seo-agent/tests/test_claim_patterns.py` (new), tests
  `tests/quality-claims.test.ts` and `tests/migration-0101.test.ts` (new).
- **Baseline.** 136 article revisions of the site's content repository at a recorded commit, deterministic checks
  only, $0 spent: 881 claims found in 122 revisions, all "requires human review" because no evidence is on record for
  Git articles (`docs/quality/baseline/report.md`). Model checks not run: LiteLLM spend, budget left alone.
- **Open.** Matching is lexical (paraphrases read as unsupported; contradicted is a heuristic a person confirms); link
  reachability is not fetched; the publishing policy rewrite is Phase 12.
