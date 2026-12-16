## D-400 A permanent, labelled quality regression dataset runs in CI (KAN-176, 2026-12-16)

- **Why.** Enterprise hardening requirement 25 (Jira KAN-176, epic KAN-158): a change to the quality code could stop
  catching a contradiction, an invented citation or a fabricated screenshot and nothing would say so. The Phase 11
  baseline (D-355) counts what the checks find in real articles; it has no labels, so it cannot tell right from wrong.
- **What changed.**
  1. `tests/fixtures/quality-regression/<category>.json`: 115 labelled cases in ten categories (contradiction 15,
     numerical 15, first-person 10, version 11, duplicate topic 13, invalid citation 11, incorrect command 12, writing
     quality 11, fabricated image 7, governance 10). Each case is real input (an article sentence with the evidence on
     record, a topic against an existing title, a citation with the recorded sources, a Lab transcript, an article, an
     image prompt, an approver, a run's check results), whether a correct platform flags it or lets it through, and the
     outcome it should get. The outcome was written from what the platform should do, not copied from what the code
     returns; every category has both flagged and clean cases.
  2. `src/lib/editorial/quality/regression.ts` (pure): runs a case through the code that decides it today
     (`evaluateClaims`, `isNearDuplicateTitle`, `compareIntent`, `duplicatesAmong`, `evidenceChecks`,
     `runArticleRules`, `fakeEvidence`, `canApprove`, `criticalBlockers`) and compares the actual outcome with the
     expected one. Result: pass, fail (a regression), expected fail (a known gap: the case names its ticket and why) or
     unexpected pass (a known gap now passes: the label must come off and the ticket be checked).
     `datasetProblems` enforces the minimum per category, both labels per category, unique ids and a ticket on every
     known failure.
  3. `tests/quality-regression.test.ts` runs every case in CI (the existing vitest job): a fail or an unexpected pass
     fails the build.
  4. `npm run quality:regression` (`scripts/quality-regression.ts`) writes `docs/quality/regression/report.md` (counts
     per category, every case's expected and actual outcome, why each known failure fails) and appends the run to
     `history.json` (commit, time, counts, ids not passing; last 50 runs). `-- --check` prints the counts only.
- **Recorded result** (first run): 115 cases, 112 pass, 3 expected fail, 0 fail. The known failures: an unquantified
  statement is never extracted as a claim, so its contradiction is missed (KAN-175); generic filler is not flagged
  (KAN-171); and the intent check misses "Reduce EKS costs" next to "Cutting Amazon EKS spend" even with Search Console
  evidence, score 0.67 under 0.75 (found after KAN-160 merged: a KAN-160 follow-up).
- **Update (KAN-171, D-389, 2026-12-16).** writing-quality-10 (generic filler) now passes with its original assertion
  (the `generic_content` finding is reported); the editor reports it as a warning, "Generic wording". A warning is the
  intended outcome, not a relaxed one: KAN-171's acceptance criteria say a below-threshold originality score is a
  warning and only copying a research source blocks approval. The case says so in its `note` field (documentation
  only; `note` never changes how a case is judged). writing-quality-12 and -13 cover the blocker (a copied paragraph
  fails Source copying; the same paragraph as a block quote passes), -14 runs the filler through the quality run
  (Originality score warns, Source copying skipped) and -15 is the clean counterpart (specific first-hand writing has
  no Generic wording finding). The known failure left in this file set is KAN-175.
- **Not in the dataset.** Cases that need a model's judgement (the Editorial Quality Reviewer, the Visual Auditor). They
  stay out of CI; a runner for them would be owner-triggered and under a LiteLLM budget limit, and is not built here.
  Nothing in this change calls a model or spends anything.
- **Compatibility.** No migration, no runtime change: the runner only reads existing functions.
- **Rollback.** Revert the PR.

## Follow-up: association category and Python parity (second independent review, 2026-12-16)

- An eleventh category, `association` (minimum 30), holds cases where the same figure belongs to another entity, role,
  metric, scope or time, each with a paraphrase and a positive control, plus ambiguous evidence (needs review) and the
  D11 paraphrases. Each case asserts its verdict and whether it blocks.
- `seo-agent/tests/test_quality_regression_parity.py` judges every single-excerpt claim case of the contradiction,
  numerical and association categories with Python `check_support`: supported must be supported, contradicted must be
  contradicted, any other verdict must never be supported. A change to one implementation that the other does not make
  fails CI.
