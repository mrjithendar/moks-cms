## D-380 Conflicting research sources are found by code, recorded, and hold a draft until a person decides (KAN-175, 2026-12-16)

- **Why.** Enterprise hardening requirement 05 (Jira KAN-175, epic KAN-158). The research evidence check (D-347) judged
  each excerpt against the claim on its own and took the best status, so a claim with one supporting and one
  contradicting excerpt was simply *contradicted*, and two sources that disagree with each other (the docs say 30 s, a
  blog says 60 s; the v1 docs say 100, the v2 docs say 500) were never recorded as a disagreement. The only conflicts in
  a brief were the ones the researcher model chose to report, and nothing downstream acted on them: the writer saw them
  as a remark, and the quality check never looked at them. A page documenting another major version ("v1" docs for a
  claim about v2) could support a claim because only dotted versions were compared.
- **What changed.**
  1. *Pairwise comparison, bounded.* `seo-agent/app/research_evidence.py` `source_conflicts(claim, records)` compares the
     excerpts retrieved for one claim (first 5 distinct excerpts, never two excerpts of the same page, so at most 10
     pairs per claim). Two excerpts conflict when, about the same subject (the densest sentence sharing half the
     claim's topic words), one states the opposite meaning of the other (the KAN-161 polarity rule, both directions),
     another value of the same kind (the KAN-164 quantity comparison, then plain numbers in otherwise matching
     statements), another version, or when one supports the claim and the other contradicts it. When the two pages
     document different major versions the conflict is of kind `version` and says so. Two paraphrases of the same
     statement are not a conflict.
  2. *Status and record.* Such a claim gets the new support status `conflicting_sources`: it is not verified and lists
     no supporting page. Each conflict is stored in the brief's `conflicts` (`seo_editorial_research.conflicts`, JSON,
     no migration) with `origin: "deterministic"`, its `kind`, `claimId`, both `evidenceIds`, both excerpts with their
     source ids, and a reason naming both pages. Conflicts the researcher model reported stay, marked
     `origin: "model_reported"`; they never verify, settle or override anything. The run summary counts
     `sourceConflicts` and the log line says how many claims the sources disagree on.
  3. *Versions.* A claim that names a bare major version ("v2", "version 2") is not supported by a page documenting
     another major version (`version_mismatch`), so the v1 page and a page about another product are never support.
  4. *Writer.* The Content Writer gets a *Must resolve* note listing each deterministic conflict: state neither side as
     fact, say that the sources differ and which source (and version) says what, or leave the point out. Model-reported
     conflicts keep the old note.
  5. *Quality.* `evidenceOf` reads the deterministic conflicts (`sourceConflictsOf`); the claim judge gives a claim that
     states the disputed claim or either side (60% of the words either way) *Requires human review* (method
     `conflicting_sources`, medium confidence) with both sources in the reason. In a crew draft it holds approval until
     the sentence changes or a person accepts it (the existing claim decisions); in a person's own article it is listed
     and does not hold. Fixed alongside: a version mismatch the research stored as a note (a string) was never read as
     a mismatch by `evidenceOf`.
  6. *Plain statements.* A sentence with no figure, quantity, version, date, production or first-hand marker was never
     a claim, so "Caching makes queries slower" passed when the evidence said "faster" (KAN-176 regression case
     contradiction-08). Such a sentence is now a claim (with no kind) when an evidence item states its opposite
     (KAN-161 polarity rule) or it takes a side where the research sources disagree; every other plain sentence is
     still left out, so articles do not grow a claim per sentence. The regression case's expected-fail marker is off.
     Seven new regression cases (contradiction-16 to 22) cover direction, state and negation in plain statements,
     agreeing and unrelated plain statements (not claims), and a side of a source conflict in a crew draft (blocks)
     and in a person's article (listed, does not block).
  7. *Calendar.* Editorial Calendar → Details → Research shows the claim as *Sources disagree* (filterable) and lists
     each conflict with its origin, both statements and the reason.
- **With KAN-172 (D-379).** A claim the sources disagree on corroborates no source: its supporting excerpts do not
  raise any page's credibility score, while a host that contradicts it still lowers the score of the pages that state
  it. KAN-172's supported-plus-contradicted test case now reads `conflicting_sources`.
- **Behaviour change.** A claim with one supporting and one contradicting excerpt was `contradicted`; it is now
  `conflicting_sources` (both are unverified; the new status says why).
- **Not changed.** No migration, no new service, queue or model call, no LiteLLM change, no production setting.
- **Known limits.** English only and lexical, like D-376 and D-377: two sources that disagree in other words are not
  caught; only excerpts retrieved for the same claim are compared; the quality match is by shared words, so a heavily
  reworded sentence in the draft can miss the conflict (the usual evidence checks still apply to it).
- **Rollout.** A research run by a new seo-agent against an old web pod would be refused for the unknown status
  `conflicting_sources`; both images roll out from the same merge, so the window is the rollout itself.
- **Rollback.** Revert the pull request. Briefs saved meanwhile keep claims with support `conflicting_sources`; the old
  web app's schema refuses that value only on a new save, and the stored rows read as unverified claims.
- **Follow-up (D11, KAN-175).** The same figures in another arrangement or form ("a 90-day certificate renewed at 60
  days", "renewal on day 60") are not a contradiction or a source conflict: the quality check asks a person
  (`quantity_context`), the research check reads `partial`. Another value still contradicts. See
  docs/progress/2026-12-16-99-same-figures-reworded.md.
- **Follow-up (Case 2, KAN-175).** An old value is never support: with KAN-164's change facet, "was 30 seconds before
  the update; now 60 seconds" contradicts a claim of 30 seconds, also when the event carries a version ("since the 2.0
  release"). Before and after in two clauses with figures are two states, not an order contradiction. See
  docs/progress/2026-12-16-99-old-and-current-values.md.
