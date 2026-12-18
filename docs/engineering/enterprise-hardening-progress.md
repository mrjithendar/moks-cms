# Enterprise hardening progress

Epic: [KAN-158](https://jithendardharmapuri.atlassian.net/browse/KAN-158) MOKS CMS — Editorial Intelligence, Content Quality and Enterprise Production Readiness. Created 2026-12-16 after the post-Phase-15 review of master a667c69.

Each ticket's Jira description holds the full specification and its own Claude Code prompt. This file is the shared tracker: every ticket's pull request edits only its own row and its own section below, so parallel pull requests don't conflict. KAN-181 owns the final state of this file and of production-readiness-report.md.

## Status words

Status moves through: To Do, In Progress, Implemented (code on a branch, tests pass locally), CI verified (all checks green on the PR), Merged, Deployed (rollout finished on the cluster), Production verified (acceptance checked against production with evidence). A ticket is Done in Jira only when it is Production verified, or, for code that has no production behaviour to check, when Merged and Deployed with the reason written in its row.

## Reserved numbers

Several agents share master, so migration and decision numbers are reserved per ticket. A ticket that turns out to need none leaves its number unused. Before merging, rebase and check that the number is still free.

- Decisions: KAN ticket for requirement NN uses D-(375+NN), for example requirement 01 uses D-376 and requirement 27 uses D-402.
- Migrations (only the tickets whose plan may need one): KAN-184 0110, KAN-169 0111, KAN-163 0112, KAN-168 0113, KAN-177 0114, KAN-183 0115, KAN-180 0116, KAN-159 0117, KAN-162 0118. Every migration is additive and ships its rollback in src/db/rollback/.

## Summary

| Req | Key                                                                 | Priority | Original phase                           | Depends on                                                                                | Status                   | Branch                                                 | PR                                                                                                                                                                                                | Merge SHA                      | CI                                                                                                                                                | Deployed                                                                                                   | Production verified                                                                                                         |
| --- | ------------------------------------------------------------------- | -------- | ---------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 01  | [KAN-161](https://jithendardharmapuri.atlassian.net/browse/KAN-161) | P0       | 11 (KAN-153); 07 (KAN-149)               | None. Unblocks KAN-164, KAN-175 and KAN-176.                                              | Deployed                 | KAN-161-polarity-contradictions                        | [#670](https://github.com/mrjithendar/moks-cms/pull/670)                                                                                                                                          | 695fcdc                        | Green                                                                                                                                             | 2026-12-16 08:19 UTC                                                                                       | Pending: needs a new crew draft whose evidence contradicts a claim                                                          |
| 02  | [KAN-164](https://jithendardharmapuri.atlassian.net/browse/KAN-164) | P0       | 11 (KAN-153); 08 (KAN-150)               | KAN-161 (shares judge())                                                                  | Deployed                 | KAN-164-quantity-claims                                | [#679](https://github.com/mrjithendar/moks-cms/pull/679)                                                                                                                                          | edd4e6d                        | Green                                                                                                                                             | 2026-12-16 09:17 UTC                                                                                       | Yes: quality baseline over the site repository, 737 quantity claims (was 0)                                                 |
| 03  | [KAN-169](https://jithendardharmapuri.atlassian.net/browse/KAN-169) | P0       | 04 (KAN-146)                             | None. Finder stays paused; verification uses the manual refresh only with owner approval. | Deployed                 | KAN-169-discovery-decision-accounting                  | [#674](https://github.com/mrjithendar/moks-cms/pull/674)                                                                                                                                          | ed2d846                        | Green                                                                                                                                             | Yes (2026-12-16 08:35 UTC)                                                                                 | Blocked: finder paused by owner                                                                                             |
| 04  | [KAN-172](https://jithendardharmapuri.atlassian.net/browse/KAN-172) | P0       | 07 (KAN-149)                             | KAN-161 (contradicted verdicts feed corroboration).                                       | Deployed                 | KAN-172-source-credibility                             | [#700](https://github.com/mrjithendar/moks-cms/pull/700)                                                                                                                                          | 4f8b482                        | Green on 544d2cf                                                                                                                                  | 2026-12-16 11:33 UTC (release 28850bf)                                                                     | Pending: read the next research run's brief through MCP and confirm sources carry credibility scores (no runs started)      |
| 05  | [KAN-175](https://jithendardharmapuri.atlassian.net/browse/KAN-175) | P0       | 07 (KAN-149); 11 (KAN-153)               | KAN-161 and KAN-164.                                                                      | Deployed                 | KAN-175-conflicting-sources                            | [#703](https://github.com/mrjithendar/moks-cms/pull/703)                                                                                                                                          | c05e5b9                        | Green on 6ad739e                                                                                                                                  | 2026-12-16 12:21 UTC ([run 49793458845](https://github.com/mrjithendar/moks-cms/actions/runs/49793458845)) | Pending: owner inspects the next research run (read only)                                                                   |
| 06  | [KAN-179](https://jithendardharmapuri.atlassian.net/browse/KAN-179) | P0       | 09 (KAN-151)                             | None.                                                                                     | Deployed                 | KAN-179-fake-evidence-images                           | [#672](https://github.com/mrjithendar/moks-cms/pull/672)                                                                                                                                          | 2c0b941                        | Green                                                                                                                                             | 2026-12-16, release of master d054a6b                                                                      | Pending: read media jobs after the next draft                                                                               |
| 07  | [KAN-182](https://jithendardharmapuri.atlassian.net/browse/KAN-182) | P0       | 10 (KAN-152)                             | None. KAN-132 runtime work stays separate (Phase 16).                                     | Deployed                 | claude/project-thread-ofxv3s                           | [#676](https://github.com/mrjithendar/moks-cms/pull/676)                                                                                                                                          | 1400791                        | Green                                                                                                                                             | 2026-12-16 08:53 UTC                                                                                       | Pending: needs a post's next lab run (Re-verify)                                                                            |
| 08  | [KAN-184](https://jithendardharmapuri.atlassian.net/browse/KAN-184) | P0       | 12 (KAN-154); 02 (KAN-144)               | KAN-161 for contradicted blockers.                                                        | Deployed                 | claude/project-thread-fduyr2                           | [#675](https://github.com/mrjithendar/moks-cms/pull/675)                                                                                                                                          | 88fa371                        | Green                                                                                                                                             | 2026-12-16 09:51 UTC (release a63893b)                                                                     | Pending: the next Calendar approval shows its audit entry and approval record (no test content created)                     |
| 09  | [KAN-185](https://jithendardharmapuri.atlassian.net/browse/KAN-185) | P0       | 15 (KAN-157)                             | Owner step: key access and namespace creation.                                            | Implemented              | claude/project-thread-iiopud                           | [#667](https://github.com/mrjithendar/moks-cms/pull/667)                                                                                                                                          |                                |                                                                                                                                                   |                                                                                                            | Blocked: owner restores the real archive (cluster key); nightly backups Dec 16 and 17 verified, no restore yet (2026-12-18) |
| 10  | [KAN-160](https://jithendardharmapuri.atlassian.net/browse/KAN-160) | P1       | 05 (KAN-147); 14 (KAN-156)               | KAN-163 for decision outcomes.                                                            | Deployed                 | KAN-160-intent-overlap                                 | [#685](https://github.com/mrjithendar/moks-cms/pull/685)                                                                                                                                          | 5eb5a0e                        | Green                                                                                                                                             | 2026-12-16 09:51 UTC (release a63893b)                                                                     | Pending: next validation run of a manual topic (finder paused by owner)                                                     |
| 11  | [KAN-163](https://jithendardharmapuri.atlassian.net/browse/KAN-163) | P1       | 05 (KAN-147); 13 (KAN-155); 14 (KAN-156) | KAN-160.                                                                                  | Production verified      | claude/project-thread-1jg6lj                           | [#691](https://github.com/mrjithendar/moks-cms/pull/691)                                                                                                                                          | 8fb06ba                        | Green                                                                                                                                             | 2026-12-16 11:10 UTC (release 979313d)                                                                     | Done 2026-12-18: list_calendar shows decision and reason on 3 items after maintenance run 0d899d62                          |
| 12  | [KAN-166](https://jithendardharmapuri.atlassian.net/browse/KAN-166) | P1       | 06 (KAN-148)                             | KAN-159 (cost estimate per article).                                                      | Production verified      | KAN-166-capacity-aware-scheduling                      | [#690](https://github.com/mrjithendar/moks-cms/pull/690)                                                                                                                                          | 124e06b                        | Green on 8b11fe9                                                                                                                                  | 2026-12-16 10:26 UTC (release b4fb357)                                                                     | Done 2026-12-18: run 85109b67 recorded capacity inputs, effective cap 1 (owner)                                             |
| 13  | [KAN-168](https://jithendardharmapuri.atlassian.net/browse/KAN-168) | P1       | 08 (KAN-150)                             | KAN-161 for judge changes.                                                                | In Review                | KAN-168-author-experiences                             | [#682](https://github.com/mrjithendar/moks-cms/pull/682)                                                                                                                                          | c88763b                        | Green                                                                                                                                             | 2026-12-16 09:37 UTC                                                                                       | Pending: owner adds an experience                                                                                           |
| 14  | [KAN-171](https://jithendardharmapuri.atlassian.net/browse/KAN-171) | P1       | 08 (KAN-150); 11 (KAN-153)               | None.                                                                                     | Deployed                 | KAN-171-originality                                    | [#701](https://github.com/mrjithendar/moks-cms/pull/701)                                                                                                                                          | e845fa5                        | Green on ac145a2                                                                                                                                  | 2026-12-16 11:54 UTC ([run 49788801510](https://github.com/mrjithendar/moks-cms/actions/runs/49788801510)) | Pending: owner runs the read-only originality baseline                                                                      |
| 15  | [KAN-174](https://jithendardharmapuri.atlassian.net/browse/KAN-174) | P1       | 09 (KAN-151); 08 (KAN-150)               | KAN-179.                                                                                  | Deployed                 | KAN-174-image-requirements                             | [#694](https://github.com/mrjithendar/moks-cms/pull/694)                                                                                                                                          | c4359d1                        | Green on d2312bb                                                                                                                                  | 2026-12-16 10:41 UTC                                                                                       | Pending: media jobs of the next draft with image requirements                                                               |
| 16  | [KAN-177](https://jithendardharmapuri.atlassian.net/browse/KAN-177) | P1       | 02 (KAN-144)                             | KAN-180 (timeline shows stages).                                                          | Implemented              | claude/project-thread-8s3opl                           | [#668](https://github.com/mrjithendar/moks-cms/pull/668)                                                                                                                                          |                                | Green                                                                                                                                             |                                                                                                            |                                                                                                                             |
| 17  | [KAN-180](https://jithendardharmapuri.atlassian.net/browse/KAN-180) | P1       | 03 (KAN-145)                             | KAN-159.                                                                                  | Deployed                 | KAN-180-execution-timeline                             | [#692](https://github.com/mrjithendar/moks-cms/pull/692)                                                                                                                                          | eb73de2                        | Green on 4cf7d2a ([run 49769621779](https://github.com/mrjithendar/moks-cms/actions/runs/49769621779))                                            | 2026-12-16 10:41 UTC ([run 49773535513](https://github.com/mrjithendar/moks-cms/actions/runs/49773535513)) | No (owner, read-only)                                                                                                       |
| 18  | [KAN-183](https://jithendardharmapuri.atlassian.net/browse/KAN-183) | P1       | 08 (KAN-150)                             | None.                                                                                     | Deployed                 | claude/project-thread-m5z0e5                           | [#669](https://github.com/mrjithendar/moks-cms/pull/669)                                                                                                                                          | 42642d7                        | Green                                                                                                                                             | 2026-12-16 08:53 UTC (release 0284f80)                                                                     | Blocked: the admin MCP server has no skills tool; check on Your skills                                                      |
| 19  | [KAN-159](https://jithendardharmapuri.atlassian.net/browse/KAN-159) | P1       | 15 (KAN-157)                             | None.                                                                                     | Deployed                 | KAN-159-cost-attribution                               | [#673](https://github.com/mrjithendar/moks-cms/pull/673)                                                                                                                                          | 94ad09c                        | Green                                                                                                                                             | 2026-12-16 09:04 UTC                                                                                       | Blocked: per-article view needs admin sign-in; MCP gives totals only                                                        |
| 20  | [KAN-162](https://jithendardharmapuri.atlassian.net/browse/KAN-162) | P1       | 02 (KAN-144); 12 (KAN-154)               | KAN-184 (audit tx).                                                                       | Deployed                 | KAN-162-emergency-controls                             | [#698](https://github.com/mrjithendar/moks-cms/pull/698)                                                                                                                                          | 17424c4                        | Green on 5b1638a                                                                                                                                  | 2026-12-16 10:41 UTC (release d692b17)                                                                     | Pending: owner OK to set Drain briefly                                                                                      |
| 21  | [KAN-165](https://jithendardharmapuri.atlassian.net/browse/KAN-165) | P1       | 15 (KAN-157)                             | Owner steps.                                                                              | Implemented              | claude/project-thread-voetkr                           | moks-cms#671; k8s-deployments#136                                                                                                                                                                 |                                |                                                                                                                                                   |                                                                                                            |                                                                                                                             |
| 22  | [KAN-167](https://jithendardharmapuri.atlassian.net/browse/KAN-167) | P1       | 03 (KAN-145); 15 (KAN-157)               | None.                                                                                     | Deployed (parts 1 and 2) | KAN-167-responsive-e2e; KAN-167-editorial-workflow-e2e | [#666](https://github.com/mrjithendar/moks-cms/pull/666); [#714](https://github.com/mrjithendar/moks-cms/pull/714)                                                                                | 0284f80 (#666); eb5f1aa (#714) | #666: [run 49747981900](https://github.com/mrjithendar/moks-cms/actions/runs/49747981900), e2e 18 of 18 passed; #714: all checks green on a018bd8 | 2026-12-16 08:53 UTC (#666); 12:58 UTC (#714, release f53450e)                                             | Not run: both are CI-only by design; a full production run would create content and spend budget (needs owner OK)           |
| 23  | [KAN-170](https://jithendardharmapuri.atlassian.net/browse/KAN-170) | P1       | 03 (KAN-145); 02 (KAN-144)               | None.                                                                                     | Production verified      | KAN-170-editorial-inventory                            | [#689](https://github.com/mrjithendar/moks-cms/pull/689)                                                                                                                                          | 4468b0a                        | Green on 464180a                                                                                                                                  | 2026-12-16 10:06 UTC                                                                                       | Done 2026-12-18: read-only inventory, all problem categories 0                                                              |
| 24  | [KAN-173](https://jithendardharmapuri.atlassian.net/browse/KAN-173) | P2       | 14 (KAN-156)                             | KAN-159.                                                                                  | Deployed                 | KAN-173-content-roi                                    | [#687](https://github.com/mrjithendar/moks-cms/pull/687)                                                                                                                                          | a63893b                        | Green                                                                                                                                             | 2026-12-16 09:50 UTC                                                                                       | Blocked: Results needs admin sign-in; MCP get_overview gives site totals only                                               |
| 25  | [KAN-176](https://jithendardharmapuri.atlassian.net/browse/KAN-176) | P2       | 11 (KAN-153)                             | KAN-161, KAN-164, KAN-179 for passing.                                                    | Merged                   | KAN-176-quality-regression-dataset                     | [#693](https://github.com/mrjithendar/moks-cms/pull/693)                                                                                                                                          | c9f5ba7                        | Green                                                                                                                                             | No runtime change (tests and docs)                                                                         | Not needed: runs in CI on every change                                                                                      |
| 26  | [KAN-178](https://jithendardharmapuri.atlassian.net/browse/KAN-178) | P2       | 15 (KAN-157)                             | P0 tickets merged and deployed; KAN-162, KAN-165.                                         | To Do                    |                                                        |                                                                                                                                                                                                   |                                |                                                                                                                                                   |                                                                                                            |                                                                                                                             |
| 27  | [KAN-181](https://jithendardharmapuri.atlassian.net/browse/KAN-181) | P2       | 15 (KAN-157)                             | All tickets.                                                                              | In Progress              | claude/project-thread-pf59ng                           | [#712](https://github.com/mrjithendar/moks-cms/pull/712) (v1), [#721](https://github.com/mrjithendar/moks-cms/pull/721) (v3), [#727](https://github.com/mrjithendar/moks-cms/pull/727) (runbooks) | e0a6a1b, 3320760, 94363f2      | Green                                                                                                                                             | Docs only                                                                                                  | Not ready: see report                                                                                                       |

## Files shared between tickets

Where two tickets touch the same file, the later one rebases on the earlier one's merge before it changes that file.

- src/lib/editorial/quality/claims.ts: KAN-161, KAN-164, KAN-175
- seo-agent/app/research_evidence.py: KAN-161, KAN-164, KAN-172, KAN-175
- src/lib/editorial/quality/checks.ts: KAN-161, KAN-172, KAN-171
- tests/quality-claims.test.ts and tests/fixtures/claim-patterns.json: KAN-161, KAN-164
- seo-agent/app/flows/content_research.py: KAN-172, KAN-175, KAN-159
- seo-agent/app/flows/writing.py: KAN-164, KAN-171
- src/lib/editorial/draft-images.ts: KAN-179, KAN-174
- src/lib/editorial/validation.ts: KAN-160, KAN-163
- seo-agent/app/topic_ranking.py: KAN-163, KAN-166
- src/lib/editorial/topic-flows.ts: KAN-160, KAN-166
- src/lib/editorial/settings.ts: KAN-184, KAN-162
- src/lib/editorial/git-import.ts: KAN-182, KAN-170
- src/lib/seo-intel/calendar.ts: KAN-168, KAN-170
- src/lib/editorial/feedback.ts: KAN-159, KAN-173
- docs/engineering/production-readiness-report.md and implementation-progress.md: every ticket; KAN-181 owns the final text

## Factual accuracy regression check (2026-12-16, master a667c69)

Run with vitest against the real claim checker and image-prompt guard. All six reported defects reproduce; KAN-161, KAN-164 and KAN-179 own the fixes.

| Test | Claim against evidence                                       | Result on master        |
| ---- | ------------------------------------------------------------ | ----------------------- |
| 1    | "reduces memory by 30%" vs "increases memory by 30%"         | supported, not blocking |
| 2    | "Kubernetes 1.30 supports …" vs "does not support …"         | supported, not blocking |
| 3    | "requires 8 GB of memory"                                    | no claim extracted      |
| 4    | "retains backups for 7 days"                                 | no claim extracted      |
| 5    | "timeout is 30 seconds"                                      | no claim extracted      |
| 6    | image prompt "green CI badge saying 100% of 42 tests passed" | not refused             |

The Python check (research_evidence.check_support) returns partial, not contradicted, for reduces/increases, supports/does not support, minimum/maximum and enabled/disabled.

## Owner decisions and owner steps

These stay with the owner and are not done by any agent:

- Real-archive restore into the restore-rehearsal namespace (KAN-185), needs cluster key access.
- Alertmanager token in monitoring/alertmanager-webhook and jithendar/jithendar-com-alertmanager, then terraform apply (KAN-165).
- Importing docs/engineering/master-ruleset.json as a GitHub ruleset (KAN-165).
- Turning the topic finder back on (paused by the owner on 2026-12-15); KAN-169 verification uses a manual run only with owner approval.
- Any production run that creates content, spends money or changes settings, including the 72-hour validation (KAN-178).
- Phase 07 evaluation numbers arrive 2026-12-20 and are not estimated before then.

## Ticket notes

Each ticket adds its evidence here under its own heading: what changed, tests run with results, CI run link, deployment and production check, risks.

### KAN-161 (01) Fix semantic factual contradiction detection (negation, direction, polarity)

- Decision D-376, draft PR #670, branch KAN-161-polarity-contradictions. No migration.
- One deterministic polarity rule in `src/lib/editorial/quality/polarity.ts` and `seo-agent/app/research_evidence.py`,
  47 shared cases in `seo-agent/tests/fixtures/claim_polarity.json`. Regression tests 1 and 2 failed on master
  (verdict supported) and now give contradicted, high confidence, blocking. Research gets support status `contradicted`.
- Local results (2026-12-16): vitest 3505 passed, 1 skipped; pytest 1965 passed, 28 skipped; lint, typecheck, build,
  docs:check, ruff and mypy clean. Browser tests not run locally.
- CI green on #670 at 6ec504e; squash-merged as 695fcdc; release run 49749895808 finished rollout 2026-12-16 08:19 UTC.
  Jira KAN-161 In Review. Production check pending: read the quality run of the next crew draft whose evidence states
  the opposite of a claim (method `polarity_*`); nothing in production was changed to test it.
- Risk: lexical, English only; a contradiction in other words is not caught. A person's article now blocks on a
  high-confidence contradiction (it used to warn).

### KAN-164 (02) Technical claim extraction and numerical verification with units (CPU, RAM, storage, durations, retention, ports, versions)

- Decision D-377, draft PR #679, branch KAN-164-quantity-claims. No migration.
- One quantity reader in `src/lib/editorial/quality/quantities.ts` and `seo-agent/app/quantities.py` with exact
  base values (memory, storage, CPU, durations, retention, rates, ports, percent, currency, counts) and 83 shared
  cases in `seo-agent/tests/fixtures/quantities.json`. Regression tests 3, 4 and 5 gave no claim on master 0284f80
  and now give claims of kind `quantity` (unsupported and blocking with no evidence; supported by converted units;
  contradicted at medium confidence by another value of the same subject). Writer and research checks compare by value.
- Local results (2026-12-16): vitest quality-claims 38 passed; pytest 1983 passed, 28 skipped; ruff, mypy, lint and
  typecheck clean. Browser tests not run locally (no browser in the sandbox).
- Merged as edd4e6d (#679); release run 49759458001 (master cdf921f) rolled out 2026-12-16 09:17 UTC. Jira In Review.
- Production verification (the ticket's procedure, `scripts/quality-baseline.ts` read-only over the site repository,
  136 revisions, 2026-12-16): claims 877 before (d054a6b) and 1256 after (88fa371); quantity 737 after, 0 before;
  number 436, version 271, date 93 and first_hand 107 unchanged. A sample of the new claims showed HTTP status codes
  ("502s") read as seconds; fixed in a follow-up PR on branch KAN-164-status-codes.
- Risk: a figures-only percent contradiction is now medium confidence (it was low); as before it blocks a crew draft, like any
  contradicted claim; an instruction sentence that only sets a value is not checked.
- Follow-up (2026-12-16, independent review, branch KAN-164-quantity-association): three reported cases were
  *Supported* at high confidence by matching numbers alone (8 GB of storage for 8 GB of memory; 16 GB of memory and
  8 GB of storage; a client timeout for a server timeout). Reproduced on master 979313d in both checkers. Each
  quantity now carries what it is a figure of (resource, client or server, source or destination, ingress or egress,
  request or limit, read or write, environment, version, minimum or maximum, statistic, period, old or new value,
  subject words). Now: case 1 Unsupported (`quantity_context`, blocks a crew draft), cases 2 and 3 Contradicted
  (`quantity_compare`), unclear evidence Requires human review. Python research gives contradicted with both figures.
  30 shared `associate` cases, 22 new dataset cases (numerical-16 to 37), TypeScript and Python tests. D-377 follow-up
  section. No migration. Overlaps KAN-172 (#700) and KAN-175 (#703) in claims.ts and research_evidence.py; merges after them.
- Follow-up merged as c6fe744 (#716); release run 49800116283 (master f53450e) rolled out 2026-12-16 12:58 UTC.
- Round 2 (2026-12-16, second review, branch KAN-164-association-round-2, draft PR #728): the four reported cases
  (API against worker, primary against replica, latency against error rate, old against current timeout) were
  *Supported* at high confidence on master 74b7378. The #716 association now also reads component, role, metric,
  scope, "before" and "after" an event, past tense beside a current value, names and determiner nouns, and a newer
  major version (Outdated). Now: cases 1, 3 and 4 Unsupported and blocking, case 2 Contradicted; ambiguous evidence
  Requires human review. Python paraphrase support agrees with TypeScript on KAN-176's 39 association cases (#722).
  D-377 second follow-up section; no migration. Rebased on KAN-175's #726; KAN-175's Case 2 work reuses this matcher.

### KAN-169 (03) Explain every rejected topic and zero-result discovery run with complete candidate decision accounting

Merged and deployed from branch KAN-169-discovery-decision-accounting, PR [#674](https://github.com/mrjithendar/moks-cms/pull/674). Decision D-378, migration 0111 (rollback in src/db/rollback/0111_discovery_decisions.down.sql).

- What changed: every raw candidate gets one decision (created, merged_into, duplicate_of, seen_before, already_covered, no_demand, unusable, over_cap, source_error) with its rule, stored in seo_discovery_decisions in the same transaction as the candidates and idempotent on (run_id, candidate_key). A signed accounting check fails the run as accounting_error and raises seo_discovery_accounting_errors_total (alert SeoDiscoveryAccountingError). Zero-result runs say why per source. Calendar → Discovery run details list every candidate grouped by decision, paged on the server. MCP run views carry per-reason counts. 30-day retention in the existing cleanup tick.
- Tests run locally: web vitest 3505 passed, 1 skipped; seo-agent pytest 1966 passed, 28 skipped; ruff, mypy, tsc, eslint, build, build-alerts --check and docs:check clean. Browser e2e not run locally (no browser in the sandbox).
- CI: all checks green on #674 (moks-cms run 49750235052, repository checks 49750235097). Merged as ed2d846 after rechecking migration 0111 and D-378 on master.
- Deployment: release run 49752064537 published the website and crews images; rollout finished 2026-12-16 08:35 UTC.
- Production check: blocked. The topic finder stays paused by the owner; verification waits for the owner's next manual run (its Details should list every candidate and the counts add up).
- Risks: an older web app ignores the new fields and an older seo-agent sends no decisions (the check is then skipped), so either deploy order is safe.

### KAN-172 (04) Source credibility scoring and mandatory evidence validation

Branch KAN-172-source-credibility. Decision D-379. No migration.

- Root causes on master (b785126c): `attribute()` kept a claim with a source and no support record verified;
  `criticalBlockers()` ignored evidence checks that could not run, so with the quality gate off a crew draft whose
  claim check was missing or unverified could be approved; no score said how far a source can be trusted.
- What changed: a deterministic credibility score (0–100, six weighted factors, stored with each factor's points) for
  every cited source, the distribution in the run detail and log; Research checks gain the minimum (default 60) and the
  weights; a crew draft's claim backed only by sources below the minimum is unsupported (`low_credibility`) with an
  actionable reason; claims need a support record to be verified; missing or unverified evidence checks are critical
  unless the article is known to be a person's. Research details show the scores and factors, weakest first.
- Tests: seo-agent `tests/test_research_evidence.py` (score table: official docs 85, unread docs 55, vendor site 58,
  unrelated page 48, other major version 75; corroboration and a vendor blog the docs contradict; weights and minimum
  validation; scores stored on the brief); `tests/quality-claims.test.ts` (weak-only claim blocked, unscored and
  person-written not gated, research brief to critical blocker with the gate off, fail-closed blockers);
  `tests/research-evidence-view.test.tsx`; `tests/editorial-research.test.ts` (settings). All new tests fail on master.
  Quality regression dataset: governance-11 and governance-12 added; 06, 08, 09 and 10 completed with the other evidence checks.
- Production check (not run): after the next research run, read the item's research brief through MCP or Research
  details and confirm each source has a score and the run log names the distribution. No run is started for this.
- Rollback: revert the PR. Scored briefs keep an extra JSON key that older code ignores.
- Merged as 4f8b482 (PR #700, CI green on 544d2cf after rebasing onto 8fb06ba), with the owner's approval. Its own
  release run was skipped because a newer master commit had landed; released with master 28850bf by run 49783887486,
  and the rollout of web, worker and seo-agent finished 11:33 UTC. Jira KAN-172 is In Review.

### KAN-175 (05) Detect conflicting research sources, unsupported claims, negations and incompatible statements

Deployed (D-380, no migration). Merged as c05e5b9 (PR #703) at 12:11 UTC after KAN-172 (#700) and KAN-171 (#701),
released by run 49793458845, rollout finished 12:21 UTC. Jira In Review. Production verification pending (owner, read only).

Follow-up D11 (KAN-181 readiness refresh): a rewording with the same figures was judged contradicted (over-blocked).
Fixed in #726 (74b7378, released 13:30 UTC): such a conflict now needs review instead (contradiction-23 to 26).
Case 2 (old against current value), on top of KAN-164 #728: branch KAN-175-old-and-current, contradiction-27 to 31.

- Decision D-380, PR #703, branch KAN-175-conflicting-sources. No migration (conflicts live in `seo_editorial_research.conflicts`, JSON).
- Final checks on 6ad739e: every CI check green (tests 1-4, seo-agent, e2e Calendar six widths, images, hygiene);
  local vitest 4043 passed, 1 skipped; pytest, ruff, mypy, tsc and docs:check clean; regression 128 of 128 pass.
- With KAN-164 (#716): source conflicts compare figures through `match_quantities`, so its subject-property-value-unit
  association (memory against storage, client against server) applies to them too. A trial merge of #716 with this
  change passed tsc, the claim tests and all 150 regression cases; #716 rebases after this merge.
- `research_evidence.source_conflicts` compares up to 5 retrieved excerpts per claim (10 pairs): opposite polarity
  (KAN-161), another quantity (KAN-164) or plain number, another version, or a supporting against a contradicting
  excerpt gives support `conflicting_sources` and a conflict with both excerpts, pages, `evidenceIds` and
  `origin: "deterministic"`; paraphrases are not conflicts. Model-reported conflicts are kept as `model_reported` and
  never resolve anything. A bare major version ("v2") against a page for another major version is not support. The
  writer gets a *Must resolve* note; the quality judge gives a crew-draft claim on either side `needs_review`
  (method `conflicting_sources`, blocking until fixed or accepted) with both sources in the reason. The run summary
  counts `sourceConflicts`. Calendar research section shows *Sources disagree* and each conflict's origin.
  A plain statement (no figure or marker) is now a claim when the evidence states its opposite or the sources
  disagree on it, so KAN-176 case contradiction-08 passes (expected-fail marker off). Seven new regression cases
  (contradiction-16 to 22) cover plain contradicted statements and conflict sides, positive and negative. With KAN-172,
  a disputed claim corroborates no source.
- Regression tests written first: docs 30 s against blog 60 s, v1 against v2 docs, paraphrases (no conflict),
  another product, model-reported only; KAN-161's supported-plus-contradicted case now reads `conflicting_sources`.
- Local results (2026-12-16): pytest 2098 passed, 28 skipped; ruff and mypy clean; lint (no new warnings) and
  typecheck clean; vitest quality-claims, research-evidence-view and user-guide pass. Browser e2e not run locally (no
  browser in the sandbox); the Calendar research section is covered by the server-rendered component test.
- Production check (needs the owner's OK, nothing run): inspect the next research run via MCP for `sourceConflicts`
  and its conflicts.
- Risk: lexical and English only; a new seo-agent talking to an old web pod during the rollout would have a research
  save refused for the unknown status (both images roll out from the same merge).

### KAN-179 (06) Prevent fabricated screenshots, terminal output, charts, dashboards, CI badges and verification results in images

- **Implemented (D-381).** Artefact rules in `src/lib/media-gen/evidence.ts` (`fakeEvidence` returns the rule and an
  actionable reason): badges, test counts, coverage, build or checks state on a page, benchmarks, metric figures on a
  panel, verification reports. Site-built prompts are checked on their article words (`siteTemplateWords`,
  `fakeEvidenceInArticleWords`). `jobs.ts` throws `FakeEvidenceError`, counts
  `moks_media_fake_evidence_refusals_total{rule,source}` and logs at most 200 characters of the prompt. The draft
  image planner skips a refused image with a "Skipped: …" note and no job. The agent runs the same rules
  (`seo-agent/app/fake_evidence.py`): the Visual crew rewrites or refuses, and every prompt is checked again before
  the image call (`seo_visual_fake_evidence_refusals_total{rule,source}`).
- **Tests.** Shared fixture `tests/fixtures/fake-evidence.json` (60 cases: 30+ refused phrasings with Test 6 and the
  five listed failure cases, allowed diagrams), run by `tests/content-aware-visuals.test.ts` and
  `seo-agent/tests/test_fake_evidence.py` (68, including crew rewrite, crew refusal and as-written refusal end to end
  with no image call). `tests/editorial-research-drafting.test.ts`: a media job refused end to end and the planner
  skipping a refused cover, then requesting it after the title is fixed. All fail on master.
- **Factual regression Test 6.** Refused with rule `artefact_badge` and the reason "would invent the result … must
  come from a real run".
- **Not built.** A code-rendered SVG from a verified CI record (no CI-run record store exists).
- **Rollback.** Revert the PR (no migration, no setting).
- **Merged and deployed.** PR #672 merged as 2c0b941 after every check on its last commit passed. Its own release
  run skipped because KAN-177 merged next; release run 49757808285 for master d054a6b (contains 2c0b941) published
  both images and rolled out. Production check pending: read the media job list after the next draft.

### KAN-182 (07) Strengthen Lab evidence integrity, authenticity, reproducibility and environment isolation

- **Implemented (D-382), PR #676.** Lab attestation v2 signs each item's output sha256, the run's runtime facts
  (from the lab manager's own Job spec and pod status) and the article and draft it ran for. The reader's page shows
  a pass only when the stored output and the article match what the lab signed; v1 passes show as "partial
  attestation"; where examples ran is worded only from signed facts. A Git article's unsigned pass is stored as
  "Not verified by the Lab". Metric `moks_lab_attestation_failures_total{reason, where}`. The reproduce button is the
  existing Re-verify (D-291).
- **Reproduced on master a667c69.** A v1 record with edited output, another post's article id and a recomputed
  checksum rendered as Passed, with "Isolated sandbox container" and "disposable, isolated test environment".
- **Tests.** seo-agent pytest 1968 passed (ruff, mypy clean); web vitest 3506 passed, lint, typecheck, build pass.
  Browser tests not run in the sandbox.
- **Not done here.** KAN-132 runtime class (gVisor or Sysbox) stays Phase 16; egress policy is not attested.
- **Merged and deployed.** Merged as 1400791 (CI green); released with master 0284f80 (rollout 2026-12-16 08:53 UTC).
- **Production check: pending.** MCP `get_post` does not return the verification summary, so the check reads the
  post's public How we tested box instead. After a post's next lab run or Re-verify, confirm it shows the signed facts
  with no "partial attestation" label and that `moks_lab_attestation_failures_total` stays flat; v1 posts show
  partial attestation until then. No lab run was started for this check.
- **Rollback.** Revert the PR; v2 passes then show "Needs a person to check" until the next lab run.

### KAN-184 (08) Harden publishing approvals, version integrity, mandatory quality blockers and transactional audit records

- **Merged and deployed (D-383, migration 0110).** PR [#675](https://github.com/mrjithendar/moks-cms/pull/675)
  merged as 88fa371 with every check green on its head; rolled out in the release of master a63893b at 09:51 UTC.
  One approval function: the quality review's Approve is
  `approvePublication` (state checks, quality checks, critical blockers read through `gates.critical`); approval,
  record and audit entry in one transaction. Migration 0110: the publication record allows only the erasure of one
  address at a time, no swap. Approve-later and the agent's approval fail closed on their governance record.
  Settings, Pause and Resume audits commit in the settings transaction (G-EV-4), with severities.
  `moks_editorial_publication_refused_total{path, reason}`.
- **Tests.** `tests/publishing-approval-integrity.test.ts`: 21 (20 written first, of which 13 failed on master). A critical blocker is
  refused on Calendar Approve, quality Approve, admin save (publish and schedule), API key save, the publish tick and
  a Git push with and without publish rights. Full suite 3514 passed locally; typecheck, lint, docs check and build pass.
- **Contradicted claims.** KAN-161 merged: a contradicted claim fails `claim_evidence`, a critical blocker, so every
  path above refuses it; a test shows the chain.
- **Not done here.** G-DUP-3 stays open. Rollback to a published version skips the blocker check by design
  (`blockersChecked: false`).
- **Production check (pending).** Nothing was created in production to test it. The next real approval on the
  Calendar should show `seo.calendar.approve` in the audit log and `blockersChecked: true` on its approval record;
  `/metrics` shows `moks_editorial_publication_refused_total` once a publish is refused.
- **Rollback.** Revert, then run `src/db/rollback/0110_publication_audit_strict.down.sql`.

### KAN-185 (09) [Verify] Production backup restoration and disaster recovery test in an isolated environment

- **Implemented (D-384).** `scripts/restore-rehearsal-report.ts` with `src/lib/backup/rehearsal-report.ts`: after the
  restore in namespace `restore-rehearsal`, compares every table's row count with `manifest.json`, every restored
  file's SHA-256 with `checksums/SHA256SUMS` and the restore job's record (signed, verified), records RTO and RPO,
  and writes report.md / report.json. Read only (READ ONLY transaction, list and read on the bucket, R2 and S3
  endpoints refused). docs/BACKUPS.md steps 5-6 run it.
- **Tests.** `tests/backup-rehearsal-report.test.ts` (13: each rule, missing upload, changed file, fewer rows,
  undeclared growth, setup admin, wrong key, unsigned, no restore recorded, damaged plain copy, endpoint guard);
  `tests/backup-recovery-rehearsal.test.ts` second test runs the report on the code rehearsal's own restore (passes,
  then names a deleted file, a changed file and a lost row). Both fail on master (the module does not exist there).
  Also run by hand against PostgreSQL 16 and an S3-compatible test server (moto, not MinIO): exit 0 on a match,
  exit 1 with each problem named after a file was deleted, a file changed and a row deleted.
- **Not done here (owner step).** The real archive (`jithendar-com-backup-2026-12-16-054642-full.zip`) has not been
  restored outside production: it needs production's `SETTINGS_ENCRYPTION_KEY` copied into the throwaway namespace
  (docs/BACKUPS.md steps 1-4), then the report (step 5), its evidence attached to KAN-185 (step 6), the namespace
  deleted (step 7). The site-renders check is the owner opening the rehearsal site through the port-forward.
- **Rollback.** Revert the PR (no migration, no setting). The rehearsal's own rollback is deleting the namespace.

### KAN-160 (10) Detect keyword cannibalization, duplicate topics and overlapping search intent before writing

Merged from branch KAN-160-intent-overlap, PR [#685](https://github.com/mrjithendar/moks-cms/pull/685), as 5eb5a0e. Decision D-385, no migration.

- What changed: a deterministic intent signature (intent class, products, versions, terms; `intent-v1`) in `src/lib/editorial/intent.ts`, mirrored in `seo-agent/app/intent.py` and held together by one fixture (10 overlapping, 10 distinct pairs). Validation compares a valid topic with published articles (weighing moks-rag similarity and Search Console queries), older open topics and calendar entries: an article overlap routes it to Content audit, a topic or calendar overlap merges it; a person's own topic only shows it. Stored as `validation.intentOverlap`, shown in Calendar → Topics, counted by `moks_editorial_topic_intent_overlap_total{outcome}`. Discovery records the overlap through KAN-169's decision accounting (`already_covered` / `same_search_intent`).
- Tests run locally: web vitest 3576 passed, 1 skipped; seo-agent pytest 1999 passed, 28 skipped; ruff, mypy, tsc, eslint and docs:check clean. Browser e2e not run locally (no browser in the sandbox).
- CI: 13 checks passed, 8 skipped on head 5075ffc (rebased on master b785126 before merge).
- Deployment: released with master a63893b (release run 49765745913, which superseded this PR's own run); jithendar-com, jithendar-com-worker and seo-agent rolled out 2026-12-16 09:51 UTC.
- Production check: pending. The finder stays paused; verification is the next validation run of a manual topic that overlaps a published article (check `intent_overlap`, reason on the topic, metric above). Jira KAN-160 is In Review.
- Risks: `overlaps` is optional and zod drops unknown fields, so either deploy order is safe. Rollback: revert the PR.

- Follow-up (intent-v2): the KAN-176 dataset case duplicate-topic-09 ("Reduce EKS costs" vs "Cutting Amazon EKS spend") failed at 0.67. Cost and saving words now read as one need in both languages; the case passes with its expected-fail marker removed (dataset 113 pass, 2 expected fail, 0 fail).

### KAN-163 (11) Intelligent content decisions: create, update, merge, expand, refresh and retire

- Decision D-386, migration 0112 (`content_decision`, `_reason`, `_inputs`, `_at` on `seo_editorial_calendar` and
  `seo_topic_candidates`; `content_decision_proposal` on the calendar item), rollback
  `src/db/rollback/0112_content_decisions.down.sql`. Branch claude/project-thread-1jg6lj, built after KAN-160 (#685)
  merged. Shared files touched narrowly: `topic-flows.ts` (two lines in `validationResultCallback`), `topic_ranking.py`
  (a table and `decision_of` after `strategy_of`), `metrics.ts` (own counters).
- Rules in `src/lib/editorial/decision.ts`; topics decided at validation, published articles by the daily maintenance
  scan. Merge and retire only propose; Confirm records an admin's confirmation and changes nothing else.
- Per-article backlinks are not measured, so no article is proposed for retirement yet (refresh instead).
- Tests: `tests/editorial-decision.test.ts` (rules tables, mapping coverage, validation → stored decision,
  propose / confirm / dismiss, MCP list, migration up / down / up), `seo-agent/tests/test_topic_ranking.py` (parity).
  The e2e Calendar click-through is not run here: Playwright browsers cannot be downloaded in this sandbox.
- Production check (written step, not run): read decisions with MCP `list_calendar` after the next daily maintenance
  scan; proposing on a production item creates a review-queue suggestion, so it waits for the owner's OK.
- Merged as 8fb06ba (PR #691, CI green on daec70f after rebasing onto c9009da). Its own release run was replaced
  while it waited; released with master 979313d by run 49779300547, rollout of web, worker and seo-agent finished
  2026-12-16 11:10 UTC. MCP `list_calendar` on production returns the new `content_decision` fields (empty until the
  next maintenance scan or validation). Jira In Review with evidence.

### KAN-166 (12) Capacity-aware scheduling based on queue depth, resources, publishing limits and budget signals

- Decision D-387, no migration (limits live in the Topic ranking setting). Branch KAN-166-capacity-aware-scheduling.
- A run's cap = min(the owner's cap left in the run, room from open drafts, drafting runs, free slots in 14 days, the
  LiteLLM budget above its reserve). Pure `capacity()` with a reason and every input; enforced again per topic under
  the schedule lock. "All valid topics" is bounded by it. The owner's live cap of 1 is never raised.
- Defaults change nothing in production: no draft or run limit until the owner sets one; 10 % budget reserve.
- Regression tests failed on master: a review queue at its limit still scheduled; two commits at once passed the cap;
  the agent ignored capacity. Browser test for the Calendar's capacity sentence not run in the sandbox (no Playwright
  browsers); covered by a server test of the same sentence.
- Merged as 124e06b (PR #690, CI green on 8b11fe9). Released with master b4fb357 by run 49770765727, rollout of
  web, worker and seo-agent finished 2026-12-16 10:26 UTC. Jira In Review with evidence.
- Pending: production check (owner OK needed, it creates content): read the next scheduling run's summary
  (`result.capacity`) with the MCP `get_flow_run`.

### KAN-168 (13) Author-specific expertise, writing preferences, approved experiences and per-website writing styles

- Decision D-388, migration 0113 (`author_experience`; `author_profile.expertise`, `writing_preferences`), rollback
  `src/db/rollback/0113_author_experience.down.sql`. Branch KAN-168-author-experiences. Did not change
  `src/lib/seo-intel/calendar.ts`, so KAN-170 is not held by it.
- An AI draft's first-hand claim ("we ran this in production") is supported only by lab results, the calendar item's
  author notes or an approved, active experience of the article's author that fits the article; otherwise
  unsupported and blocking (regression test failed on master: no experiences existed). An experience at another
  organisation than the claim names does not count; revoked or expired ones stop counting. `claims.ts` changed by one
  condition (agreed with the coordinator while KAN-164 owns it).
- Writer `agents-v8` gets approved experiences, expertise and writing preferences as data. Style guide read from the
  site's `config/style-guide.md` at run time, compiled constant kept as fallback; jithendar.com draft PR
  [#118](https://github.com/mrjithendar/jithendar.com/pull/118) adds the site's file (merge after this is live: it
  rolls two workloads).
- Admin: Author profile gets Areas of expertise, Writing preferences and an expandable Approved experiences section
  (author or admin, audited). Gauge `moks_editorial_first_hand_claims{support}`.
- Local results (2026-12-16, before rebase on 2c0b941): vitest 3545 passed, 1 skipped; pytest 1980 passed, 28
  skipped; lint, typecheck, docs:check, ruff and mypy clean. Browser tests not run locally (the sandbox cannot
  download Playwright browsers).
- CI green on #682 at 7f66d58; squash-merged as c88763b; released by run 49761245470 (master 0f33136e), rollout
  finished 2026-12-16 09:37 UTC. Jira KAN-168 In Review.
- Production check (owner step): add an experience on Author profile, then read the next crew draft's quality run
  (claim with evidence `experience:<id>`, gauge count). Nothing in production was changed to test it.
- Risk: relevance and the organisation check are lexical ("at <Name>" only).

### KAN-171 (14) Content originality evaluation and detection of repetitive, generic and derivative content

Deployed (D-389, no migration). Merged as e845fa5 (PR #701) at 11:44 UTC after KAN-172 (#700, 4f8b482), released by
run 49788801510, rollout finished 11:54 UTC. Jira In Review. Production verification pending (owner, read only).

- **Problem.** Originality was the reviewer's opinion only; a paragraph copied word for word from a research source and
  a generic, filler-heavy article could both pass.
- **Change.** 5-word shingles (TypeScript and Python, one shared fixture), quotes and code left out. Mandatory, critical
  check `source_copying` (a paragraph ≥ 60% or the article ≥ 15% from one research source blocks approval); advisory
  check `originality_score` 0–100 (source, own corpus, boilerplate, repetition, contributions), a warning below the
  minimum (default 60) or with a generic introduction; score stored in the check's evidence in the quality run.
  Thresholds in Settings → Quality review → Originality. The writer is sent back once with a `copied` issue.
  `QUALITY_VERSION` quality-v3, so earlier runs are not judged on the new checks. Editor finding "Generic wording"
  (`generic_content`, warning, editor scope only, so stored audit scores do not change).
- **Regression dataset.** writing-quality-10 (generic filler) passes with its original input and assertion (the
  `generic_content` finding is reported); its known-failure marker is off. A warning, not a blocker, is the intended
  outcome under the ticket's acceptance criteria ("Generic intro flagged"; "below threshold is a warning, copying a
  source above X% is a blocker"); the case and D-400 say so. New cases 12 (copied paragraph blocks), 13 (the same
  paragraph quoted passes), 14 (filler through the quality run: Originality score warns), 15 (specific writing: no
  Generic wording).
- **Evidence.** `tests/originality.test.ts` (43) fails on master (modules missing) and passes;
  `seo-agent/tests/test_shingles.py` (7). On the branch rebased onto KAN-172: vitest 4023 passed, 1 skipped; pytest,
  ruff, mypy, lint, typecheck, docs:check and build pass. CI on ac145a2 (rebased on e0a6a1b) all green, including e2e
  "Calendar, six widths"; not run locally (the sandbox cannot download Playwright browsers).
- **Production check (read only).** `npx tsx scripts/originality-baseline.ts` over published articles, in a read-only
  transaction; the owner runs it (cluster access). Nothing in production was changed to test it.
- **Rollback.** Revert e845fa5; stored quality-v3 checks stay as history, the saved `originality` setting key is
  ignored by the older code.

### KAN-174 (15) Image consistency, writer-to-image-planner integration, visual relevance and existing asset reuse

- **Implemented (D-390), no migration.** `src/lib/editorial/image-requirements.ts` maps the writer's
  `image_requirements` onto the article before the headings: the cover's description, a diagram or illustration in
  its own section within the owner's numbers (still a maximum), an image already in the section kept, or an unmet row
  (`failed`, "Not planned: <reason>", `generation.plan.unmet`, no job; Retry images skips it) for a removed section, a
  screenshot, a second image for one section, a number used up, a second cover or a Git article with its own images.
  Every requirement maps to an entry. The description leads the request (cover summary, diagram focus, illustration
  hint) and is kept on the row for retries and regenerations.
- **Reuse.** An image an earlier draft of the same article put in a section with the same heading, of the same kind,
  still in the media library with alt text, is recorded as made (`generation.reusedFrom`) and placed by the next
  settle: no job. One fingerprint counts once.
- **Style.** Editorial Settings → Images → Site visual style (`styleProfile`, at most 300 characters) in cover and
  illustration prompts; a save without it keeps it.
- **G-QC-3.** `seo-agent/app/flows/media.py` keeps no image when the reviewer accepts none: the job fails
  `review_rejected` with the advice; the draft row gets the note and the draft the `visual_review_rejected` flag.
- **Observability.** `moks_editorial_image_plan_total{source, outcome}`; the plan log line counts requirements,
  heading entries, reuses and unmet ones; agent event `media_review_rejected`.
- **Tests.** `tests/editorial-image-requirements.test.ts` (10, 8 fail on master), 4 new in
  `tests/editorial-research-drafting.test.ts`, `seo-agent/tests/test_media_flow.py` (34). Full vitest suite: 3680
  passed, 1 skipped. Playwright "Draft images section" not run here: the sandbox cannot download browsers.
- **Merged as c4359d1** (PR #694) at 10:08 UTC. The shared account marked it ready and merged it before the CI run on
  its last commit (d2312bb) ended; that run then passed (13 checks, the rest skipped), as did the two earlier heads.
  Released by run 49773535513 (master d692b17, which contains c4359d1); rollout finished 10:41 UTC. Jira In Review.
- **Rollback.** Revert c4359d1 (no migration; a saved `styleProfile` key is ignored by the old code).
- **Production check (owner's OK needed, it spends image budget).** After the next calendar draft whose writer lists
  image requirements: `list_media_jobs` over MCP and the draft's review page (rows from requirements, unmet rows with
  reasons, no regenerated reuse).

### KAN-177 (16) Safe workflow resumption from failed stages with checkpointing, idempotency and retry controls

Implemented (D-391, migration 0114), not yet merged or deployed.

- **Problem.** A draft that failed after research could only be restarted from the beginning (Generate again,
  Improve), which researched again: the same research model calls, paid twice. Automatic retries are off (owner's
  choice), so this is a person's action.
- **Change.** Research checkpoint keyed by (lineage `calendar:<id>`, stage `research`, inputs hash) in
  `seo_flow_checkpoints`, written when a complete brief is stored. Calendar detail → "Resume from failed stage"
  (contextual, admins only, audit `calendar.resume`, compare-and-set so two presses start one run) starts research with
  `resume: true`; the flow reuses the brief only when the hash matches, else says why and researches.
- **Relay idempotency.** Already on master since Phase 02 (D-184): `jobs.py` sends an Idempotency-Key on
  `POST /jobs/run`; a replay test was added.
- **Retries.** Unchanged and off by default (Automatic retries 0).
- **Evidence.** `seo-agent/tests/test_stage_checkpoints.py` (6 tests: researcher called once on resume, 0 research
  tokens, changed inputs research again) fails on master (module missing) and passes on the branch; seo-agent suite
  1961 passed, 28 skipped; ruff and mypy clean. `tests/flow-checkpoints.test.ts` (7) and the `/jobs/run` replay test in
  `tests/callback-idempotency.test.ts` pass. E2E of the Calendar button not run: Playwright browsers cannot be
  downloaded in this sandbox.
- **Follow-up.** KAN-180 (timeline) can show `outputs.checkpoint` per run. Images are not checkpointed (Retry images).

### KAN-180 (17) Complete editorial execution timeline for every Calendar item (stages, durations, inputs, outputs, costs, evidence, failures, traces)

- **Implemented (D-392, migration 0116).** `src/lib/editorial/timeline.ts` `timelineOf()` merges, in one paged SQL
  statement, every run in the item's D-394 lineage (topics, post, drafts, child runs; a topic with no Calendar item
  too) with lifecycle changes, pipeline states and audited admin actions on the item, its topics and drafts. Each run
  shows stage, outcome, start, duration, cost (D-394 rule, same figure as AI cost), tokens, model calls, inputs and
  outputs summary, error, trace id, links, and a resumed run's checkpoint (KAN-177 hook). Calendar item details gain
  an expandable "Timeline" section that opens on the newest page; `GET /api/admin/editorial/workspace/timeline` pages
  it (admins only). No prompts, model answers, transcripts' text or audit details are shown.
- **Cost source.** `seo_flow_run_calls` transcripts are pruned, so cost uses the D-394 rule; the transcript count is
  shown.
- **Tests.** `tests/editorial-timeline.test.tsx` (11; fail on master). Calendar e2e opens Timeline at every width
  (CI only: the sandbox cannot download Playwright browsers).
- **Rollback.** Revert the PR; optionally run `src/db/rollback/0116_audit_target_index.down.sql`.
- **Production check (owner, read-only).** Open a published item's Timeline in Calendar details.
- **Deployed.** PR [#692](https://github.com/mrjithendar/moks-cms/pull/692) squash-merged as `eb73de2` at 10:08 UTC with
  every check green on its head `4cf7d2a` (tests, check, seo-agent, hygiene, Calendar browser test at six widths). Its
  own release run was replaced by later merges; release run 49773535513 for master `d692b17` (contains `eb73de2`)
  published the website and crews images and rolled out at 10:41 UTC. Not production verified. Jira In Review.

### KAN-183 (18) Centralize skill management: assignments, versioning, effective prompt preview, testing and rollback

- **Implemented (D-393, migration 0115).** Every change to an admin skill (Your skills) is kept as an immutable
  version in `seo_agent_skill_versions` (trigger refuses UPDATE and DELETE; existing skills backfilled). Roll back
  writes the chosen version again as a new, audited version (`seo.skill.rollback`); updates check the version they
  read (409 on a concurrent change). Preview goes through the SEO agent's registry preview
  (`POST /skills/admin/preview`). Your skills shows "Versions, preview and roll back" per skill. One store for new
  edits: registry skills still change only through code review.
- **Failure cases.** A run already going keeps the text it fetched; the next run uses the rolled-back version and
  records it as `name@vN` with its sha256. A version naming a removed agent cannot be restored (409 with the issues).
- **Tests.** `tests/skill-versions.test.ts` (13; 12 fail on master) and 3 in `seo-agent/tests/test_agent_admin.py`.
  CI green on 379a313. Browser tests not run in the sandbox (no Playwright browsers).
- **Not done here.** A dry test run for admin skills (registry skills have `skill_test_flow`); retired News Desk
  defaults stay as D-365 left them (their history now survives deletion).
- **Merged and deployed.** #669 merged as 42642d7 (08:25 UTC). Its own release run was superseded in the release
  queue; the next release (KAN-167's merge 0284f80, which contains 42642d7) published and rolled out at 08:53 UTC.
- **Production check: blocked.** The plan was to read skills over the admin MCP server after release, but that server
  has no skills tool (its settings groups do not include skills). What is left: open Your skills in the admin, open
  "Versions, preview and roll back" on one skill and see version 1 (backfill). No run was started and nothing was
  rolled back in production.
- **Rollback.** Revert the PR and run `src/db/rollback/0115_skill_versions.down.sql`.

### KAN-159 (19) Read-only AI cost attribution per article, topic, crew, flow, model and failed execution

Deployed: PR [#673](https://github.com/mrjithendar/moks-cms/pull/673) merged as `94ad09c` on 2026-12-16 08:37
UTC after CI went green on `4e735d7` (tests, check, seo-agent, hygiene, Calendar browser test at six widths). Its
own release run waited behind later merges and was replaced; the release of `d054a6b` (which contains it) built
the website and crews images and rolled out at 09:04 UTC. Not production verified.

- Decision D-394, migration 0117 (two partial indexes, rollback in `src/db/rollback/`).
- `src/lib/editorial/costs.ts`: a run's cost is max(own record incl. earlier attempts, booked calls); an article's
  cost covers its lineage (item, topics, post, drafts, child runs), failed runs included. Calendar item and Results
  each gain an expandable "AI cost" section. Lab research is booked in `seo_llm_usage`. Daily read-only drift
  against LiteLLM spend (`moks_llm_cost_drift_*`). No budget changes.
- Local: full vitest 3503 passed; seo-agent pytest 1957 passed; typecheck, lint, ruff, mypy, docs:check pass.
- Production verification: blocked. MCP `get_llm_usage` reports tokens and cost by purpose and model only, not
  per article, and the per-article "AI cost" section needs an admin sign-in. Read on 2026-12-16 09:05 UTC for
  the day: crew $3.61 (116 calls), prompt review $0.10, visual metadata $0.05, news classify $0.001. The first
  drift point is comparable after the second daily reading. Owner step: open one published article's Calendar
  item, note its AI cost, and compare it with Results > AI cost by model for the same day.

### KAN-162 (20) Centralized editorial emergency controls: pause, resume, queue management, graceful draining and human-approval-only mode

Merged as 17424c4 (PR #698, CI green on 5b1638a; the PR was merged before CI finished and every check then passed).
Released with master d692b17 by run 49773535513, rollout finished 2026-12-16 10:41 UTC. Jira In Review.

- Decision D-395. No migration: the mode is additive JSON fields with defaults in the editorial settings document
  (migration 0118 was reserved and is not used).
- Modes Normal, Drain, Stop and Human approval only, set in Editorial → Calendar → Emergency control (admins only,
  confirmation, optional reason). Compare-and-set on `modeVersion` under the KAN-184 settings lock; `editorial.mode`
  audit entry in the same transaction. The stored settings are never rewritten by the mode.
- SEO agent: kickoff refuses new runs under Drain and Stop (409), the execution manager holds queued root runs, and
  Stop cancels running runs at the next stage boundary. Queue panel lists queued and running runs with Cancel.
- Metrics `seo_editorial_mode{mode}` and `seo_editorial_mode_changed_timestamp_seconds`; alert
  `EditorialEmergencyModeNotNormal` (24 h) in docs/seo/prometheus-alerts.yml. Copying it to the cluster's rules is
  an owner step (this ticket opens no k8s-deployments PR).
- Tests: `tests/editorial-emergency-mode.test.ts` (15) and `seo-agent/tests/test_emergency_mode.py` (11), both
  failing on master. Browser test of the panel: not added; the sandbox cannot download Playwright's browser.
- Production verification (needs the owner's OK): set Drain briefly, check that a manual kickoff is refused and a
  running run finishes, then set Normal.

### KAN-165 (21) [Verify] Production monitoring: Prometheus rules, Alertmanager, notification delivery test and GitHub required checks

Decision D-396. No migration. Status: Implemented; delivery not verified in production until the owner steps below.

- **Site (moks-cms).** Settings → Email & notifications → Send a test → Send test alert: a synthetic Alertmanager
  payload through the webhook's own code path with the configured token; admin only, three per ten minutes, audited
  as `alerts.test`, token never logged. It names the failure: webhook off, token mismatch, no mail provider, no
  recipients, send failed. `tests/master-ruleset.test.ts` checks every required check in `master-ruleset.json` is a
  job a pull-request workflow reports. The seven rules the worker already emails carry `delivered_by: web-worker`.
- **Cluster (k8s-deployments#136).** The 29 editorial rules appended to `alerts.yml` (78 rules, promtool SUCCESS),
  Alertmanager routes `delivered_by="web-worker"` to `discard`, promtool rule tests for five rules, promtool in CI,
  README "Test delivery end to end".
  KAN-169 (#674) added a 30th rule, `SeoDiscoveryAccountingError`, after #136 merged; the cluster copy needs it
  added in a follow-up k8s-deployments pull request (the owner merges cluster changes).
- **Owner steps (not done here).** 1. The same long random token in Secrets `monitoring/alertmanager-webhook` and
  `jithendar/jithendar-com-alertmanager`. 2. `terraform apply` of minikube-infrastructure (applies Alertmanager, the
  29 rules and the discard route). 3. Restart the site. 4. Send test alert in the admin, and the amtool test from the
  Alertmanager pod; confirm both emails. 5. Prometheus → Alerts lists the `moks-cms-*` groups. 6. Import
  `docs/engineering/master-ruleset.json` as a ruleset on master.
- **Not run here.** Playwright (no browser in the sandbox); helm-based tests run in CI only.
- **Reconciliation (independent review, section 4, read-only).** The generated rules are now 31: KAN-162 added
  `EditorialEmergencyModeNotNormal`. `scripts/build-alerts.py --compare` against k8s-deployments master: 30 of 31
  identical, that rule missing. Alertmanager config `amtool check-config` SUCCESS; routing 17 rules to the site, 14 to
  `discard`. Required checks are not enforced on master (the only ruleset targets no branch). Remaining owner steps,
  exact commands and the block to paste: `docs/engineering/monitoring-owner-actions.md`.

### KAN-167 (22) [Verify] Responsive browser testing and end-to-end editorial workflow testing on mobile and desktop

Decision D-397. No migration.

- **Problem.** No workflow ran a browser and Playwright had only 375 and 1440 px, so the Calendar was never checked at
  390, 768, 1024 or 1920 px, with long titles, or from the keyboard (Phase 15 report, section 5).
- **Change.** Six projects from `e2e/viewports.ts`; `e2e/calendar-responsive.spec.ts` (list, keyboard, approve, a
  screenshot per width); seed adds a long title and one draft to approve per width; `scripts/e2e-ci.sh`; CI job `e2e`
  (GitHub-hosted, cached Chromium, artifacts), non-blocking.
- **Found and fixed.** At 768 px the Calendar list was 34 px wider than its box (first CI run). Below 1024 px Priority now
  shows under the title and the date may wrap.
- **Tests.** `tests/e2e-browser-coverage.test.ts` fails on master and passes on the branch. Browser results: CI job only
  (none ran in the sandbox). CI run 49747981900 on 2161de3: 18 of 18 browser tests passed at all six widths; runs
  49746262662 (3 of 18) and 49747049145 (17 of 18) found the sign-in limit, a wrong menu check and the 768 px overflow.
- **Owner step.** Make `e2e (Calendar, six widths)` a required check once it has been green on master.
- **Rollback.** Delete the `e2e` job or revert.
- **Merged and live.** #666 merged as 0284f80; release rolled out 2026-12-16 08:53 UTC. Making the job required is
  still the owner's step.

**Part 2: the whole editorial workflow, end to end, in isolation** (the independent review's section 4; PR #714).

- **Change.** `tests/editorial-workflow-e2e.test.ts`: one topic from Discovery to Maintenance through the web app's
  entry points (PGlite; agent, storage, Lab and live site stubbed); the eleven failure scenarios; the key assertion
  (seven critical checks × gate on and off × before and after scheduling = 28 cases, plus a queued Publish: no automatic
  path publishes); controls that publish when nothing failed.
- **Found and fixed.** With the quality gate on, a scheduled post never published by itself: the publication time was
  in the quality content hash, scheduling set it, and the checks went stale with nothing to run them again. The time
  is now left out; old runs stay current (`quality/facts.ts` `contentHashes`).
- **Tests.** 46 pass locally after merging master; 15 of the 41 original workflow tests fail on the code before the
  fix. The first CI run on #714 failed 30 of them because master gained KAN-172 (a research claim needs the
  agent's support record) and KAN-171 (source copying is a seventh critical check): the fixture claims now carry
  `support: "supported"` as the agent sends it, and the key assertion covers seven checks (28 cases). CI: every check
  green on a018bd8 (master with KAN-175 and KAN-176 merged in).
- **Not covered, not faked.** The agent's own flows and crews, real model output, the real Lab sandbox, real image
  models, the real public site.
- **Reported to KAN-164.** A paraphrase carrying the same three numbers was judged to contradict its claim.
- **Merged and live.** #714 merged as eb5f1aa (user approved, 2026-12-16 12:16 UTC). Its own release built and
  smoke-tested the image but the registry push failed ("unknown blob") on both architectures; one re-run was replaced
  by newer merges in the release queue. The release of master f53450e (run 49800116283), which contains eb5f1aa,
  published and rolled out at 12:58 UTC. Production verification not run (a full production run creates content and
  spends budget; needs owner OK).

### KAN-170 (23) Reconcile historical published articles, drafts, Git articles, scheduled content, failed runs, queued workflows and orphaned records (read-only inventory first)

- Decision D-398 (docs/seo/decisions/D-398-read-only-editorial-inventory.md). No migration.
- Calendar GET no longer writes: `listCalendar()` and `getItem()` stopped reconciling; the worker tick does
  (`calendarReconcileTick`). Regression test (`tests/editorial-inventory.test.ts`, reads with the session read only)
  fails on master with "cannot execute UPDATE in a read-only transaction" and passes on the branch.
- Read-only inventory: `src/lib/editorial/inventory.ts` (19 kinds with ids, dry-run plan, keyset-paged SELECTs),
  `scripts/editorial-inventory.ts` (`npm run inventory:editorial`), MCP `get_editorial_inventory` (seo:read),
  gauges `moks_editorial_inventory_*`. Both known failure cases (post trashed but item published; Git article with a
  renamed slug) are kinds of their own. No fix is applied by any code.
- Local evidence: full vitest 3696 passed, 1 skipped; typecheck, lint (no new warnings), build; seo-agent ruff, mypy,
  pytest 2069 passed, 28 skipped. Script run against a real PostgreSQL 16 through a SELECT-only role: report written,
  kinds listed with ids. No browser tests (no UI change).
- Merged as 4468b0a (PR #689, CI green on 464180a: 13 checks passed). Released and rolled out by run 49768301463,
  rollout finished 2026-12-16 10:06 UTC. Jira In Review with evidence.
- Pending: production verification is the owner's read-only run (runbook in docs/seo/EDITORIAL_AUTOMATION.md
  "Editorial inventory").
- Production reconciliation (independent review, section 5), 2026-12-16 11:00 to 11:14 UTC, read only through the
  MCP read tools (`get_editorial_inventory` was not exposed on that connection yet). Nothing was changed. Report:
  https://claude.ai/artifact/7KPYHR9DymXNSNah4wsjf9 (Jira comment 10291). Found: 112 published, 65 drafts, 127 Git
  files, 179 active Calendar items, nothing queued or running. Owner decisions listed: 9 Git articles marked ready in
  the repository but unscheduled in review; 2 topics published twice (the only orphans); 6 groups of overlapping
  drafts; 7 items past their slot. Open question for engineering: the 35 Git items in review show pipeline state
  `calendar_created`.
- Second pass, 2026-12-16 about 12:55 UTC, read only (independent review 2, section 3): root cause, owner action and
  article ids for each finding in the report's "Second pass" section and Jira comment 10302. No code change needed
  for F1, F2, F3 or F5. F4 showed the overdue flag compared dates only, so slots that passed earlier the same day were
  not flagged: `pastPlannedSlot()` in `src/lib/seo-intel/calendar.ts` now compares the planned time too (an item
  with no time is overdue from the next day, as before). Regression test in `tests/seo-intel-cms.test.ts`.

### KAN-173 (24) Measure content ROI, organic search performance, content decay, conversions and cost per organic click

- **Decision.** D-399. Read-only, no migration: `src/lib/editorial/roi.ts` combines the existing outcome windows (D-156,
  D-351), AI cost (D-394), GA4 key events and the site analysis's `content_decay` finding.
- **Shown.** Results: a Return column per article and one expandable Content ROI section (cohorts by source, category,
  month published) with "Export cohorts CSV"; ROI columns appended to the per-article CSV.
- **Acceptance.** Cost per organic click only when clicks > 0, else "no clicks yet" (also "not measured yet", "no AI
  cost recorded"); GA4 not connected reads "GA4 not connected". `tests/editorial-roi.test.ts` fails on master (no ROI
  module) and passes on the branch.
- **Production check.** Open Calendar → Performance summary → Content ROI, or the cohorts CSV (admin sign-in). MCP
  `get_overview` reports site KPIs only, so it cannot show this.
- **Rollback.** Revert the pull request.
- **Release.** #687 merged 2026-12-16 09:36 UTC as a63893b (merged by the shared account before CI on the head commit
  finished; every check on that commit then passed). jithendar-com and the worker rolled out 09:50 UTC, seo-agent
  09:51 UTC. Production check recorded as blocked until an admin opens Results.

### KAN-176 (25) Permanent content quality regression dataset with at least 100 representative test cases

Merged: PR [#693](https://github.com/mrjithendar/moks-cms/pull/693), squash commit c9f5ba7 (2026-12-16 10:08 UTC). Decision D-400, no migration, no runtime change.

- What changed: 115 labelled cases in `tests/fixtures/quality-regression/` (contradiction 15, numerical 15, first-person 10, version 11, duplicate topic 13, invalid citation 11, incorrect command 12, writing quality 11, fabricated image 7, governance 10), each with real input, whether it should be flagged or pass, and its expected outcome. `src/lib/editorial/quality/regression.ts` runs each case through the code that decides it today and compares; `tests/quality-regression.test.ts` runs them all in CI, where a regression or an unexpected pass fails the build. `npm run quality:regression` writes `docs/quality/regression/report.md` and `history.json`.
- Recorded result: 112 pass, 3 expected fail, 0 fail, at b48bf64 and again on master after the merge (history.json). Known failures: contradiction-08 (an unquantified statement is not extracted as a claim, KAN-175), writing-quality-10 (generic filler not flagged, KAN-171), duplicate-topic-09 ("Reduce EKS costs" next to "Cutting Amazon EKS spend" scores 0.67 under 0.75 even with Search Console evidence: a KAN-160 follow-up, found after KAN-160 merged).
- Tests: web vitest 3834 passed, 1 skipped locally; eslint 0 errors, tsc and docs:check clean. CI green on the last commit (run 49770719055: tests, build, e2e, hygiene).
- Note: the PR was marked ready and merged by the shared account at 10:08 UTC, about three minutes before CI on its last commit (a merge of master, docs only) finished; that run then passed.
- Not built: model-judged cases (Editorial Quality Reviewer, Visual Auditor). They stay out of CI; a runner would be owner-triggered under a LiteLLM budget limit. Nothing here calls a model or spends.
- Rollback: revert the PR.
- Case count on master: 198 cases, 198 pass, 0 expected fail, 0 fail. KAN-175 #729 (fc99a0a, Case 2, old against current value) added contradiction-27 to 31 (198). Before that, after the second independent review: KAN-176 #722 added an `association` category of 39 cases (the review's four cases, a paraphrase and a positive control for each, every listed variation, two ambiguous cases that must go to review, two D11 paraphrases), passing after KAN-175 #726 (74b7378, D11) and KAN-164 #728 (8819b2f) added 4 more. `seo-agent/tests/test_quality_regression_parity.py` runs every single-excerpt claim case of the contradiction, numerical and association categories through Python `check_support` and requires the web app's outcome (94 of 94 agreed at #722; 99 of 99 with #729's five cases). Earlier: KAN-164 #716 (c6fe744) added the first quantity-association cases (150); KAN-175 #703 (c05e5b9) fixed contradiction-08 and added 7 unquantified-contradiction cases (128); KAN-171 #701 (e845fa5) added writing-quality-12 to 15 and fixed writing-quality-10 (121); KAN-172 #700 (4f8b482) added governance-11 and 12 (117); KAN-160 #704 (2d72e1c) fixed duplicate-topic-09 (115).
- Audit for weakened assertions (independent review, 2026-12-16, full findings on KAN-176): none on master or in #700, #701, #703 or #716; changed cases keep their expected outcomes. writing-quality-10 still asserts the generic_content finding; #701 documents that generic filler is a warning by design (advisory Originality score, not an approval blocker) and writing-quality-14 asserts that warning. The three cases that asserted only blocking now assert the verdict: version-08 outdated by version_compare, first-person-05 unsupported (the only notes are for another organisation), numerical-07 unsupported (5 percentage points does not support 5%, matching numerical-36). The review's three quantity cases (memory vs storage, two quantities in one sentence, server vs client timeout), which returned supported with high confidence before #716, are covered by KAN-164's cases and pass.

### KAN-178 (26) [Verify] Controlled 72-hour production validation covering the complete editorial lifecycle

Not started. Plan for the owner's approval written: [72h-validation-plan.md](72h-validation-plan.md) (D-401), step 7 of
[final-acceptance-runbook.md](final-acceptance-runbook.md). The window needs the owner's explicit OK.

### KAN-181 (27) Measurable enterprise readiness acceptance criteria and final evidence-based readiness report

In Progress. Report: [enterprise-readiness-report.md](enterprise-readiness-report.md) (D-402). Version 1 merged as
e0a6a1b (#712), version 3 as 3320760 (#721); final acceptance runbook and 72-hour plan merged as 94363f2 (#727,
prepared, not run; subtasks KAN-186 and KAN-187). Version 3.3 checked on master `57b741a` (2026-12-16, 16:00 UTC),
with a release verification table: every epic merge up to `57b741a` is deployed, the second review's fixes included
(KAN-164 #728, KAN-176 #722, KAN-175 #729, whose release needed a re-run after a registry error).
Verdict: not ready. Final acceptance criteria A1 to A9 (review section 7) and B1 to B14 (this ticket's targets) each
carry a metric, evidence and state; `tests/enterprise-readiness-report.test.ts` refuses a Pass without linked evidence
and a ready verdict while any of A1 to A9 is open. Pass: A1, A4, B5, B10, B14 (D12 fixed: the second review's four
cases block in TypeScript and are not supported in Python; dataset 198 of 198). Open or Blocked: no open P0 defect,
but KAN-185's real-archive restore and the production checks that wait on the paused automation, and the owner's
steps (alert delivery, ruleset, reconciliation decisions, 20-draft evaluation, 72-hour observation), with exact steps
in section 5 of the report and in final-acceptance-runbook.md. This ticket stays out of Done while any of A1 to
A9 is not Pass.

## Production checks, 2026-12-18 (read only, through the site's MCP)

- KAN-170: `get_editorial_inventory` at 01:35 UTC (read only, dry run): 222 calendar items, 179 posts, 70 open
  drafts, 0 active runs. Every problem category is 0; the only finding is the info category post_without_item (2),
  the two CrewAI posts already on the owner's unpublish list. Git file categories ran without the site repository.
  Jira Done.
- KAN-166: schedule_topic_flow run 85109b67 (2026-12-17 03:13 UTC) recorded its capacity inputs (owner cap 1, review
  22, drafting 9, LiteLLM team $85.16 of $100, $0.8195 per article, reserve 10%) and an effective cap of 1, limited
  by the owner. Jira Done.
- KAN-185: nightly backups on 2026-12-16 and 2026-12-17 completed and were validated; no restore operation has run.
  Still blocked on the owner's real-archive restore.
- Content checks (01, 04 to 08, 10, 11, 15): one test draft was started with the owner's OK (Improve on the OpenAI
  Skydive item, run 66f74e41). Research stopped it with research_insufficient: 1 independent source behind the
  verified claims, minimum 2. Cost $0.14, nothing written or published. These checks still wait on a draft that
  reaches the writer.

## Terraform lifecycle draft checks, 2026-12-18 (read only, through the site's MCP)

The owner started Generate draft on "Terraform lifecycle rules I rely on". Research run dd7f49f0 passed (15 claims,
13 verified, 4 sources, 2 independent, $0.19) and draft run 07c51f89 wrote draft 6c3b1f11 ($0.53), now in review.
Nothing was approved or published.

- KAN-163 (11): Production verified. After maintenance run 0d899d62, `list_calendar` shows content_decision
  "create" with a reason on items e40bad9a, 00a39d39 and eb15fc45. Jira Done.
- KAN-172 (04): the independent-source gate worked on both runs (Skydive stopped at 1 of 2, Terraform passed at
  2). Per-source scores are not in the MCP; the owner reads them in Research details. Stays In Review.
- KAN-175 (05): sourceConflicts is not in the MCP; the owner reads Research details. Stays In Review.
- KAN-161 (01): this draft has no contradicted claim, so no polarity verdict was seen. Stays In Review.
- KAN-179 (06), KAN-174 (15): no image job ran for the draft; Add images spends image budget (owner's OK).
- KAN-182 (07): the draft had no lab; the writer flagged every command as not run and recorded no output. The
  How we tested check still waits on a lab run.
- KAN-184 (08): waits on a real approval by the owner.
- KAN-160 (10): the MCP shows validation counts only, so intent_overlap was not seen.
