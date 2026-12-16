## D-376 Evidence that says the opposite contradicts a claim (KAN-161, 2026-12-16)

- **Why.** Enterprise hardening requirement 01 (Jira KAN-161, epic KAN-158). The claim-to-evidence check (D-355) and
  the research evidence check (Phase 07, D-345) matched claims to evidence by word overlap and figures, so evidence
  that said the opposite with the same words passed: "The database reduces memory consumption by 30%" was *supported*
  by "The database increases memory consumption by 30%", and "The API supports streaming responses" by "The API does
  not support streaming responses". Reproduced on master (a667c698) by the regression tests before the fix.
- **What changed.**
  1. *One deterministic polarity rule on both sides.* `src/lib/editorial/quality/polarity.ts` and the polarity section
     of `seo-agent/app/research_evidence.py` split claim and evidence into clauses ("but", "however", ";", …), read
     each clause's negation (not, never, no, cannot, any "n't", "no longer") and its words on six axes: direction
     (increase/reduce, faster/slower, improve/degrade), state (enabled/disabled, supported/unsupported,
     required/optional, allowed/blocked, available/unavailable, deprecated/introduced), bound (minimum/maximum, at
     least/at most), order (before/after), truth (true/false, always/never) and negation. Two clauses conflict when
     they share at least half of the claim clause's content words and their polarity differs; a double flip ("does not
     reduce" vs "increases") agrees, and "not only … but also", "whether or not" and "no more than" vs "at most" are
     not conflicts. No model is called.
  2. *Shared cases.* `seo-agent/tests/fixtures/claim_polarity.json` (47 cases: 36 conflicts across every kind, both
     ways, and 11 controls) is read by `tests/quality-claims.test.ts` and `seo-agent/tests/test_claim_polarity.py`, so
     a change to one side fails the other. It sits beside `claim_patterns.json` (D-355), the repository's place for
     shared fixtures; the ticket named `tests/fixtures/claim-polarity.json`.
  3. *Quality claims.* `judge()` returns *contradicted* when any evidence item conflicts: confidence **high** when
     nothing supports the claim, **medium** when another item states it as written (a person decides which is right).
     Method `polarity_<kind>`; the evidence reference is the conflicting item; the reason names both words
     (`Retrieved source text contradicts it. The evidence says "increases"; the article says "reduces".`); the stored
     excerpt is the conflicting sentence. A high-confidence contradiction of a material claim now blocks in an article
     a person wrote too (it used to warn only), until fixed or accepted by an admin; the figures-only contradiction
     stays low confidence and warns there. The claim evidence check's details count `polarity` by kind; a structured
     log line `claim_polarity_conflict` names the run, claim key, kind and evidence reference (no article text).
  4. *Research evidence.* `check_support` returns the new status **contradicted** (added to `SUPPORT_STATUSES` and the
     web app's `CLAIM_SUPPORT`) instead of supported or partial when the researcher's quote, or the passage matched
     by the claim's words, says the opposite. `assess` records the conflict (kind, both words, reason) on the evidence
     record, and a claim any cited source contradicts is *contradicted*, never verified, even if another source
     supports it. The brief's claim note says so with the source's words; the run's evidence summary, log line and the
     draft flow's detail count it. The research evidence panel shows it in red; the quality check reads contradicted
     excerpts as evidence so the conflict reaches the claim list.
- **Not changed.** No migration (statuses live in jsonb, verdict `contradicted` already existed), no new service,
  queue, agent or model call, no LiteLLM change. Existing figures-only contradiction (D-355) and the partial downgrade
  for a one-sided negation (`polarity_conflict`) are kept. Production settings are untouched.
- **Known limits.** English only, and lexical: a contradiction stated with other words ("uses more memory" vs
  "reduces memory") is not caught, and a passage that conflicts only through another sentence's subject is not read.
  A contradiction is evidence for a person to judge, never a model verdict.
- **Rollback.** Revert the pull request. Stored claims and research briefs keep `contradicted`, which older code shows
  as a contradicted claim (quality) and as an unknown status (research panel); no data needs changing.
