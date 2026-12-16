## D-355 Claim-to-evidence quality checks (Phase 11, 2026-12-16)

- **Number.** Merged as D-350 (#598) a minute after Phase 06 (#594) also took D-350; renumbered so the numbering check
  passes. Code comments and docs that say "Phase 11 (D-350)" mean this decision.

- **Why.** The owner's Phase 11 asked for one quality evaluation built on the existing checks, research evidence, RAG
  and the Lab: every material factual claim linked to its evidence and classified (supported, contradicted,
  unsupported, outdated, opinion, requires human review); deterministic verification wherever possible, with a model's
  verdict never counted as proof; hard blockers for invented citations, unsupported claims, failed or invented Lab
  output and missing evidence; the report in the Calendar record and the article editor; fixing one failed section; a
  score that never overrides a blocker; and a baseline from real articles with no invented numbers.
- **Already in place (not new here).** The D-180 check catalogue, runs, gate, report and approval; the Editorial
  Quality Reviewer and Visual Auditor (models through LiteLLM); research briefs with claim evidence and Phase 07
  support verdicts and excerpts (D-345, D-347); Lab blocks, transcripts and flags (D-206, D-291); the writing check's
  first-person, production and figure patterns (D-346); the article rules (D-134); the section rewrite (D-317).
- **What changed.**
  1. *Claims* (`src/lib/editorial/quality/claims.ts`, pure). Sentences of the prose (no code, tables, MDX tags or
     footnote text) that state a figure, count, version, dated event, production use or first-hand result. Each is
     matched against the evidence on record: Lab output (passed blocks), retrieved source excerpts and research quotes
     that Phase 07 marked supported or partial, research claims marked verified, and the author's notes from the brief.
     Word overlap plus every figure present gives *supported*; the same statement with other figures *contradicted*
     (low confidence); a newer version of the same product, or a stale or other-version source, *outdated*; a claim
     the research marked unverified, or nothing at all, *unsupported*; "I think…" *opinion*; a first-hand statement or
     unretrieved citation in an article a person wrote, *requires human review*. A first-hand claim in a crew draft
     needs Lab output or the author's notes; research does not count for it. No model is called.
  2. *Who it blocks.* In an article the crew wrote (a `new_article` draft), a material claim that is not supported or
     an opinion blocks approval until it is backed, fixed or accepted by an admin. In an article a person wrote (Git,
     the editor), the author is the source: those claims are listed and the check warns. A person's rejection always
     blocks. Decisions are kept by the claim's normalised sentence, so they carry to later runs until the sentence
     changes.
  3. *Seven checks* (check version `quality-v2`, rules only): claim evidence, citation validity (malformed, placeholder
     or private hosts; in crew drafts a link to a site no research source came from), execution evidence (bad Lab blocks
     left in, verify-marked code with no Lab run), software versions, broken references (footnotes, anchors),
     accessibility (link text, table headers) and content freshness. The first four are mandatory. Runs made by
     `quality-v1` are not judged by checks it did not have.
  4. *Critical blockers* (`CRITICAL_CHECKS`). A failed claim evidence, citation validity, execution evidence, software
     versions or factual evidence check (and research sources when a crew draft makes claims) refuses approval in both
     approval paths and holds publishing eligibility, even when the quality gate is switched off. The quality score
     ((passed + ½ warnings) ÷ checks that applied) is shown beside them and never lifts one.
  5. *Storage* (migration 0101): `seo_quality_claims` (per run: claim, kinds, verdict, confidence, method, evidence
     reference, source, applicable version, excerpt, blocking) and `seo_quality_claim_reviews` (per post and claim key:
     accepted or rejected, note, who, when). Both cascade with their run or post. Rollback:
     `src/db/rollback/0101_quality_claims.down.sql`.
  6. *API and screens.* `GET /api/admin/editorial/quality/{id}/claims` (filter by verdict or blocking, paged on the
     server, at most 100) and `POST …/claims` (accept, reject with a note, clear; admins signed in as themselves only;
     audited `seo.calendar.quality_claims`; the claim checks are judged again at once with no model, and an item waiting
     on its checks is checked again). The Calendar record's quality part shows critical failures and the score, then
     a Claims and evidence card (one list, a filter, server paging, Accept, Reject, Clear, and Rewrite for a crew
     draft's section with blocking claims). The post editor shows a one-box summary with a link to the record.
  7. *Automation.* With the quality gate off, an item's critical blockers are still read before it is scheduled or
     published (from its current check run, else the rules run in memory: no model, nothing written), so the
     automation never publishes a crew draft with an unbacked claim or an invented citation. The model-based checks
     stay behind the Quality review switch: forcing them under the automated policy was tried and dropped, because it
     changed every automated item's path and its model spend (Phase 12 owns the publishing policy).
- **Baseline.** `scripts/quality-baseline.ts` over a content repository's MDX at a recorded commit, deterministic
  checks only; the report and dataset are in `docs/quality/baseline/`. Model checks were not run (LiteLLM spend; the
  owner asked to leave the budget).
- **Not changed.** No new service, queue or provider key; the seo-agent flows and LiteLLM aliases are unchanged (the
  claim patterns now have a fixture both sides test). The publishing policy rewrite is Phase 12.
- **Known limits.** Matching is lexical: a paraphrase with different words reads as unsupported, and "contradicted" is
  a heuristic a person confirms. Sentences are split on punctuation and read in English. Citation reachability is not
  fetched; links are checked for form and against the research's sources.
