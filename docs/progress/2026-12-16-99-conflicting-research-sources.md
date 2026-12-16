## Conflicting research sources are found by code and hold a draft until a person decides (D-380, KAN-175, 2026-12-16)

- The research evidence check compares the excerpts retrieved for each claim (at most 5, so 10 pairs): opposite
  meaning, another value of the same kind, another version, or a supporting against a contradicting excerpt marks the
  claim *Sources disagree* (`conflicting_sources`, unverified) and records the conflict with both pages
  (`origin: "deterministic"`). Paraphrases of the same statement are not a conflict. Model-reported conflicts are kept
  as `model_reported` and settle nothing. The run summary counts `sourceConflicts`.
- A page for another major version or another product no longer supports a claim.
- The writer is told to state neither side as fact; the quality check gives a crew-draft claim on either side
  *Requires human review* with both sources, holding approval until fixed or accepted.
- A plain statement with no figure or marker is now checked when the evidence states its opposite or the sources
  disagree on it (KAN-176 case contradiction-08 passes; its expected-fail marker is off).
- Calendar → Details → Research shows the claims and the conflicts with their origin.
- No migration. Tests: `seo-agent/tests/test_source_conflicts.py`, `test_claim_polarity.py`,
  `tests/quality-claims.test.ts`, `tests/research-evidence-view.test.tsx`, `tests/quality-regression.test.ts`. Rollback: revert.
