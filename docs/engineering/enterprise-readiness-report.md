# Enterprise readiness report: epic KAN-158

KAN-181 (requirement 27, D-402). Version 3.3, 2026-12-16 16:00 UTC, checked on master `57b741a` (#732). Production
runs master `57b741a` (release run [49824248167](https://github.com/mrjithendar/moks-cms/actions/runs/49824248167), website, rollout 14:58 UTC). Every change merged up to `57b741a` is
deployed, including the second review's fixes: KAN-164's association fix `8819b2f` (#728, 13:57 UTC), KAN-176's
association cases `ec04942` (#722, 14:08 UTC) and KAN-175's old-value fix `fc99a0a` (#729). The first attempt of
#729's release run [49816482025](https://github.com/mrjithendar/moks-cms/actions/runs/49816482025) failed at 14:16 UTC in `release website (amd64)` with `unknown blob` from the image
registry; the re-run of the failed job published it and its rollout finished at 14:33 UTC (section 2a). `a832643`
(#730) and `57b741a` (#732, KAN-189) change only docs and tests. Version 3 was checked on `f53450e`.

This report sorts every acceptance criterion of the 27 tickets in epic
[KAN-158](https://jithendardharmapuri.atlassian.net/browse/KAN-158) by how far its evidence goes, lists every
remaining defect, incomplete ticket, production dependency and owner action, and states pass or fail for each final
acceptance criterion. Evidence is a pull request, a merge commit, a CI run, a test run recorded here, a Jira comment
or a read-only production reading. Nothing that could not be checked is marked as passed. Writing this report changed
no production resource, setting, schedule, budget or content.

Sections 1 to 5 of the independent review of 2026-12-16 11:08 UTC were done in other tickets: quantity association
(KAN-164, #716), PRs #700, #701 and #703 (all merged), the dataset (KAN-176, 150 cases), the end-to-end workflow with
failure scenarios (KAN-167, #714) and the read-only production reconciliation (KAN-170). This report reads their
tickets and is refreshed as their work lands. Sections 1, 2 and 5 of the second review (12:51 UTC) landed in
KAN-164 (#728), KAN-175 (#729), KAN-176 (#722) and this report; its section 6 runbooks are in
[final-acceptance-runbook.md](final-acceptance-runbook.md) (#727), prepared and not run.

## Verdict

**Not ready.** Verdict: Not ready.

The code of 26 of the 27 tickets is merged and deployed (KAN-178 has not started; section 2a), and every merged
change passed CI on its last commit. Both independent reviews' critical factual cases now block: the first review's
three quantity cases and the second review's four (another entity, an old value, another role, another metric) give
*unsupported* or *contradicted*, blocking, in TypeScript, and are not supported in Python (D12 fixed). The regression
dataset passes 198 of 198 with no expected failures, and its 39 association cases run in both checkers. The platform
is still not ready to be called enterprise production ready, because:

1. **Nothing new is production verified** apart from KAN-164's read-only baseline and KAN-170's read-only
   reconciliation. Editorial automation has been paused since 2026-12-15 16:28 UTC, so the checks for KAN-172, KAN-175
   and most other tickets wait on the next research or crew run, which is the owner's decision.
2. **Owner-only steps are open:** isolated restore of the real archive (KAN-185, P0), alert delivery (token,
   terraform apply, test email), the GitHub ruleset, decisions on the reconciliation findings, the 20-draft human
   evaluation and the 72-hour observation (KAN-178), which needs the owner's explicit OK before it starts.
3. **Master has no required checks yet** (D7), so CI verification is not complete until the owner imports the ruleset.

## 1. Final acceptance criteria

State is one of Pass, Fail, Open (not yet measurable or not yet done) or Blocked (waits on the owner or on a
production run). A criterion is Pass only with linked evidence; `tests/enterprise-readiness-report.test.ts` refuses
a Pass row without a link. A1 to A9 are the review's section 7. B1 to B14 are the targets in KAN-181's own
description.

| Id | Criterion | Metric and method | Current evidence | State | What is missing |
| --- | --- | --- | --- | --- | --- |
| A1 | All critical factual regression cases pass | Dataset run (`npm run quality:regression -- --check`) plus every critical case an independent review reported | Dataset on master `fc99a0a`, run in this review: 198 cases, 198 pass, 0 expected fail, 0 fail. First review's cases 1 to 3: case 1 *unsupported*, cases 2 and 3 *contradicted*, all blocking ([#716](https://github.com/mrjithendar/moks-cms/pull/716)). Second review's cases 1 to 4 on `fc99a0a` (14:20 UTC), TypeScript: API vs worker *unsupported*, was 30 s now 60 s *contradicted*, primary vs replica *unsupported*, latency vs error rate *unsupported*, all blocking; Python `check_support`: all four *partial* (not support). Fixed by [#728](https://github.com/mrjithendar/moks-cms/pull/728) and [#729](https://github.com/mrjithendar/moks-cms/pull/729); the same four verdicts on the deployed `ec04942`. The four cases and 35 more are the dataset's association category ([#722](https://github.com/mrjithendar/moks-cms/pull/722)), which seo-agent's parity test runs through `check_support` in CI | Pass | Code and CI only; how the checker behaves on real drafts is A8 and A9. Python gives *partial* where TypeScript gives *contradicted* for case 2; both block support, and the parity test accepts either |
| A2 | No unresolved P0 defects | Jira P0 tickets in a Done-ready state and no open P0 finding | All nine P0 tickets merged and deployed: KAN-161, 164, 169, 172, 175, 179, 182, 184, 185. D1, D2, D3 and D12 fixed and deployed ([#728](https://github.com/mrjithendar/moks-cms/pull/728), [#729](https://github.com/mrjithendar/moks-cms/pull/729)); no open P0 defect. Not yet accepted: KAN-185's real-archive restore, and the production checks of KAN-172 and KAN-175, which wait on the next research run | Open | KAN-185 restore (O1); next research run read for KAN-172 and KAN-175 (O5) |
| A3 | Complete CI verification | Every check green on the last commit of every merged PR; release and rollout green | Every merged epic PR has an all-green last commit (checked for #701, #703, #714, #716 in this review; earlier ones in their Jira comments). Every release of an epic merge rolled out green through run [49800116283](https://github.com/mrjithendar/moks-cms/actions/runs/49800116283) (master `f53450e`, 12:58 UTC); KAN-164's own run was cancelled as superseded and its change shipped in that run (section 2a). Not complete: master still has no required checks, so nothing stops a red merge (D7) | Open | Owner imports `docs/engineering/master-ruleset.json` (O6) |
| A4 | Responsive browser tests pass | CI job `e2e (Calendar, six widths)` | Green on the latest PR head, run [49780013599](https://github.com/mrjithendar/moks-cms/actions/runs/49780013599) (#703), and on every merged ticket head since #666 ([run 49747981900](https://github.com/mrjithendar/moks-cms/actions/runs/49747981900): 18 of 18 at 375, 390, 768, 1024, 1440, 1920 px) | Pass | Calendar only. The job runs on pull requests, not on master pushes; it is not a required check; screenshots are CI artifacts, not attached to KAN-167; no production smoke at 375 and 1440 px yet (O9) |
| A5 | Successful isolated disaster recovery rehearsal | `npm run rehearsal:report` exit 0 on the real archive restored in namespace `restore-rehearsal` | In code: passes in CI ([KAN-185 merge a8ac433](https://github.com/mrjithendar/moks-cms/commit/a8ac4332184f9877c4c9d3e46af95817fd4e1207)). Archive `jithendar-com-backup-2026-12-16-054642-full.zip` (305 MB, R2) completed and verified 2026-12-16. Real-archive restore not run | Blocked | Owner step O1 |
| A6 | Verified alert delivery | Owner confirms the admin test alert and the amtool test email; Prometheus lists the moks-cms groups | Code merged ([7abdeac](https://github.com/mrjithendar/moks-cms/commit/7abdeace030a70c6ba8596539772adb69fd6b73c)), cluster rules merged (k8s-deployments #136, #139). Token, terraform apply and test emails not done | Blocked | Owner step O2 |
| A7 | Historical content reconciliation | Read-only inventory in production with every finding owned and a recommended action | Inventory code deployed (KAN-170, 4468b0a, 10:06 UTC). Read-only reconciliation in production, 11:00 to 11:14 UTC, through the MCP read tools ([tracker, KAN-170 section](enterprise-hardening-progress.md); Jira comment 10291): 112 published, 65 drafts, 127 Git files, 179 active Calendar items, nothing queued or running; owner decisions listed (9 ready Git articles unscheduled, 2 topics published twice, 6 groups of overlapping drafts, 7 items past their slot). The inventory tool itself (`get_editorial_inventory`) was not yet exposed over MCP, so it has not run in production | Open | Owner decisions on each finding (O3); D9 answered; one run of the inventory tool in production |
| A8 | Human evaluation of 20 technical drafts | 20 AI drafts scored by a person against a written rubric, results recorded | No draft has been written since the hardening changes went live. Rubric, record table and pass written in [final-acceptance-runbook.md](final-acceptance-runbook.md) step 3; record on KAN-187 | Open | Owner OK to produce drafts (spends LiteLLM budget) and the owner's review (O10) |
| A9 | Controlled 72-hour production observation | KAN-178 plan approved by the owner, window run in Human approval only mode, report with real numbers | KAN-178 is To Do. Plan for approval written ([72h-validation-plan.md](72h-validation-plan.md)), not approved, not started | Blocked | Owner's explicit OK (O11). Must not start from an agent |
| B1 | Zero P0 | Same as A2 | See A2 | Open | See A2 |
| B2 | Zero unexplained discovery outcomes | Sum of decisions equals raw candidates on every discovery run | Code and tests deployed (KAN-169, ed2d846); no discovery run since: the finder is paused by the owner | Blocked | One owner-approved manual run (O4) |
| B3 | Zero duplicate publications on retry | Duplicate-address count on published posts; replay tests | Tests pass in CI (Phase 02, D-340). Production reading in Phase 15: the 100 newest posts have no duplicate address. Not re-read since the hardening releases | Open | The KAN-170 reconciliation's duplicate kinds read in production |
| B4 | Zero unauthorized publications | Every publish path refuses a critical blocker; publication record per publish | 21 tests ([KAN-184 #675](https://github.com/mrjithendar/moks-cms/pull/675)); no publication since the release to read | Open | Audit and approval record of the next real approval (O5) |
| B5 | Zero accepted contradictions in the dataset | Dataset contradiction and numerical categories, 0 fail and 0 expected fail, and no reviewed contradiction accepted | Dataset 198 of 198 on `fc99a0a`, 0 expected fail; the second review's case 2 (30 s changed to 60 s) is *contradicted* and blocking, and is dataset case association-02 ([#722](https://github.com/mrjithendar/moks-cms/pull/722), [#729](https://github.com/mrjithendar/moks-cms/pull/729)) | Pass | Code and CI only; reviewed contradictions on real drafts come with A8 |
| B6 | Zero fabricated Lab evidence | Lab attestation v2 failures; v1 records shown as partial | Tests deployed (KAN-182, 1400791). No lab run or Re-verify since | Open | Next Re-verify, read the post's How we tested box (O5) |
| B7 | Traceability | Every run of a Calendar item shown with stage, cost and trace | Timeline deployed (KAN-180, eb73de2); AI cost per article deployed (KAN-159, 94ad09c) | Open | Owner opens one published item's Timeline and AI cost (O5) |
| B8 | Isolated restore | Same as A5 | See A5 | Blocked | O1 |
| B9 | Alert delivery | Same as A6 | See A6 | Blocked | O2 |
| B10 | Responsive Calendar | Same as A4 | See A4 | Pass | See A4 ([run 49780013599](https://github.com/mrjithendar/moks-cms/actions/runs/49780013599)) |
| B11 | Interruption recovery | Resume from the failed stage reuses research; replay runs once | Tests deployed (KAN-177, [d054a6b](https://github.com/mrjithendar/moks-cms/commit/d054a6b8ec74859969e38a2d000734b6925d5944)); no production resume | Open | Owner-approved resume of a real failed draft (O5) |
| B12 | At least 20 human-reviewed AI articles | Same as A8 | See A8 | Open | O10 |
| B13 | 72-hour validation | Same as A9 | See A9 | Blocked | O11 |
| B14 | Limitations written down | Every ticket lists what it did not do | Section 6 of this report and each ticket's section in the tracker | Pass | Kept current as tickets land ([tracker](enterprise-hardening-progress.md)) |

## 2. Tickets by evidence stage

Stages, in order: Implemented (code on a branch), CI verified (all checks green), Merged, Deployed (rollout finished),
Production verified (acceptance checked against production with evidence). "Owner" names the owner step that the
next stage waits on (section 5). Jira status read at 14:15 UTC: every ticket In Review except KAN-178 (To Do) and
KAN-181 (In Progress); the epic is To Do. No ticket is Done. KAN-181 has two subtasks for final acceptance steps,
[KAN-186](https://jithendardharmapuri.atlassian.net/browse/KAN-186) (Topic Finder restart) and
[KAN-187](https://jithendardharmapuri.atlassian.net/browse/KAN-187) (20-draft evaluation), both To Do.

| Req | Key | P | Jira | Highest stage reached | Merge | Next stage waits on |
| --- | --- | --- | --- | --- | --- | --- |
| 01 | [KAN-161](https://jithendardharmapuri.atlassian.net/browse/KAN-161) | P0 | In Review | Deployed (08:19 UTC) | 695fcdc | A new crew draft whose evidence contradicts a claim (O5) |
| 02 | [KAN-164](https://jithendardharmapuri.atlassian.net/browse/KAN-164) | P0 | In Review | Deployed: association fix `8819b2f` (#728) by run 49811649582, rollout 13:57 UTC; the second review's cases block (D12 fixed) | edd4e6d, d967718, c6fe744, 8819b2f | A new crew draft read over MCP (O5); automation paused |
| 03 | [KAN-169](https://jithendardharmapuri.atlassian.net/browse/KAN-169) | P0 | In Review | Deployed (08:35) | ed2d846 | Owner-approved manual discovery run (O4) |
| 04 | [KAN-172](https://jithendardharmapuri.atlassian.net/browse/KAN-172) | P0 | In Review | Deployed (run 49783887486, 11:33 UTC) | 4f8b482 | Next research run, read over MCP (O5); automation paused |
| 05 | [KAN-175](https://jithendardharmapuri.atlassian.net/browse/KAN-175) | P0 | In Review | Deployed: D11 fix `74b7378` (#726, 13:30 UTC) and old-value fix `fc99a0a` (#729) by run 49816482025 (second attempt; the first failed on a registry error), rollout 14:33 UTC; case 2 *contradicted* (D12 fixed) | c05e5b9, 74b7378, fc99a0a | Next research run: `sourceConflicts` read over MCP (O5); automation paused |
| 06 | [KAN-179](https://jithendardharmapuri.atlassian.net/browse/KAN-179) | P0 | In Review | Deployed | 2c0b941 | Next draft's media jobs (O5) |
| 07 | [KAN-182](https://jithendardharmapuri.atlassian.net/browse/KAN-182) | P0 | In Review | Deployed (08:53) | 1400791 | Next lab run or Re-verify (O5) |
| 08 | [KAN-184](https://jithendardharmapuri.atlassian.net/browse/KAN-184) | P0 | In Review | Deployed (09:51) | 88fa371 | Next real approval (O5) |
| 09 | [KAN-185](https://jithendardharmapuri.atlassian.net/browse/KAN-185) | P0 | In Review | Deployed (report script; release run 49747454064) | a8ac433 | Real-archive restore (O1) |
| 10 | [KAN-160](https://jithendardharmapuri.atlassian.net/browse/KAN-160) | P1 | In Review | Deployed (09:51; intent-v2 10:56) | 5eb5a0e, 2d72e1c | Next validation of a manual topic (O4) |
| 11 | [KAN-163](https://jithendardharmapuri.atlassian.net/browse/KAN-163) | P1 | In Review | Deployed (run 49779300547, 11:10) | 8fb06ba | Read decisions after the daily maintenance scan |
| 12 | [KAN-166](https://jithendardharmapuri.atlassian.net/browse/KAN-166) | P1 | In Review | Deployed (10:26) | 124e06b | Owner OK to read the next scheduling run (O5) |
| 13 | [KAN-168](https://jithendardharmapuri.atlassian.net/browse/KAN-168) | P1 | In Review | Deployed (09:37); site style file live (jithendar.com #118) | c88763b | Owner adds an approved experience (O5) |
| 14 | [KAN-171](https://jithendardharmapuri.atlassian.net/browse/KAN-171) | P1 | In Review | Deployed (run 49788801510, 11:54 UTC) | e845fa5 | Owner runs `scripts/originality-baseline.ts` read only (O5) |
| 15 | [KAN-174](https://jithendardharmapuri.atlassian.net/browse/KAN-174) | P1 | In Review | Deployed (10:41) | c4359d1 | Owner OK for a draft with images (O5) |
| 16 | [KAN-177](https://jithendardharmapuri.atlassian.net/browse/KAN-177) | P1 | In Review | Deployed (run 49757808285) | d054a6b | Owner-approved resume (O5) |
| 17 | [KAN-180](https://jithendardharmapuri.atlassian.net/browse/KAN-180) | P1 | In Review | Deployed (10:41) | eb73de2 | Owner opens a Timeline (O5) |
| 18 | [KAN-183](https://jithendardharmapuri.atlassian.net/browse/KAN-183) | P1 | In Review | Deployed (08:53) | 42642d7 | Owner opens Your skills, Versions (O5) |
| 19 | [KAN-159](https://jithendardharmapuri.atlassian.net/browse/KAN-159) | P1 | In Review | Deployed (09:04) | 94ad09c | Owner compares one article's AI cost (O5) |
| 20 | [KAN-162](https://jithendardharmapuri.atlassian.net/browse/KAN-162) | P1 | In Review | Deployed (10:41) | 17424c4 | Owner OK to set Drain briefly (O7); alert rule to cluster (O8) |
| 21 | [KAN-165](https://jithendardharmapuri.atlassian.net/browse/KAN-165) | P1 | In Review | Deployed with master d054a6b (run 49757808285) and every release since; cluster PRs merged, not applied. #725 (`18ac4ab`, script and docs) changed no image | 7abdeac, 18ac4ab | O2, O6; owner runs the rule comparison script from #725 against the cluster copy |
| 22 | [KAN-167](https://jithendardharmapuri.atlassian.net/browse/KAN-167) | P1 | In Review | Deployed: part 1 (08:53); part 2 (workflow end to end, #714) `eb5f1aa` with master `b7b6837` (run 49798171298, 12:47 UTC) | 0284f80, eb5f1aa | Required check (O6), production smoke (O9) |
| 23 | [KAN-170](https://jithendardharmapuri.atlassian.net/browse/KAN-170) | P1 | In Review | Deployed (10:06); read-only production reconciliation done (11:14); Calendar overdue fix `2feaaec` (#724) deployed by run 49803807867, rollout 13:18 UTC | 4468b0a, 2feaaec | Owner decisions on its findings and one inventory-tool run (O3) |
| 24 | [KAN-173](https://jithendardharmapuri.atlassian.net/browse/KAN-173) | P2 | In Review | Deployed (09:50) | a63893b | Owner opens Content ROI (O5) |
| 25 | [KAN-176](https://jithendardharmapuri.atlassian.net/browse/KAN-176) | P2 | In Review | Deployed: association category and Python parity test `ec04942` (#722) by run 49812857361, rollout 14:08 UTC; 198 cases on `fc99a0a`, 0 expected fail | c9f5ba7, 391b442, f53450e, ec04942 | Model-judged runner (not built, owner-triggered) |
| 26 | [KAN-178](https://jithendardharmapuri.atlassian.net/browse/KAN-178) | P2 | To Do | Not started | none | Owner's explicit OK (O11) |
| 27 | [KAN-181](https://jithendardharmapuri.atlassian.net/browse/KAN-181) | P2 | In Progress | Merged (this report, #712, #721, #727; runbooks prepared, not run) | e0a6a1b, 3320760, 94363f2 | Every A criterion Pass |

## 2a. Release verification

Each merged change, the first release run whose commit contains it, and when that rollout finished. The release job
checks out the merge commit (`RELEASE_SHA` in the scope job's log) and builds only images whose code changed since
their `:latest`; the rollout pins the `:latest` digests and waits for `jithendar-com`, `jithendar-com-worker` and
`seo-agent` to roll out. A run whose commit is not the newest on master is cancelled and the next merge releases both,
which is what happened to KAN-164: its own run 49798990011 was cancelled and `c6fe744` shipped with `f53450e`. Every
change that touches the crews image (`seo-agent/`) shipped in a run that rebuilt crews; the four website-only merges
(`a8ac433`, `e0a6a1b`, `391b442`, `eb5f1aa`) skipped crews correctly. Checked on 2026-12-16 13:05 UTC from the run
logs, and for the merges after `f53450e` at 15:58 UTC. Run 49816482025 needed a second attempt: its first failed on a
registry `unknown blob` and published nothing; deployed is not production accepted (section 2 and section 1).

| Ticket | Merge (PR) | Release run | Released commit | Rollout finished (UTC) | Images rebuilt |
| --- | --- | --- | --- | --- | --- |
| KAN-185 | a8ac433 (#667) | [49747454064](https://github.com/mrjithendar/moks-cms/actions/runs/49747454064) | a8ac433 | 07:59 | website |
| KAN-161 | 695fcdc (#670), 88fa371 (#675) | [49749895808](https://github.com/mrjithendar/moks-cms/actions/runs/49749895808), [49765745913](https://github.com/mrjithendar/moks-cms/actions/runs/49765745913) | 695fcdc, a63893b | 08:19, 09:51 | website, crews |
| KAN-169 | ed2d846 (#674), 7abdeac (#671), 68529a1 (#678) | [49752064537](https://github.com/mrjithendar/moks-cms/actions/runs/49752064537), [49757808285](https://github.com/mrjithendar/moks-cms/actions/runs/49757808285) | ed2d846, d054a6b | 08:35, 09:03 | website, crews |
| KAN-167 | 0284f80 (#666), eb5f1aa (#714) | [49753395703](https://github.com/mrjithendar/moks-cms/actions/runs/49753395703), [49798171298](https://github.com/mrjithendar/moks-cms/actions/runs/49798171298) | 0284f80, b7b6837 | 08:53, 12:47 | website, crews; website |
| KAN-182 | 1400791 (#676), cdf921f (#681) | [49753395703](https://github.com/mrjithendar/moks-cms/actions/runs/49753395703), [49759458001](https://github.com/mrjithendar/moks-cms/actions/runs/49759458001) | 0284f80, cdf921f | 08:53, 09:17 | website, crews |
| KAN-183 | 42642d7 (#669) | [49753395703](https://github.com/mrjithendar/moks-cms/actions/runs/49753395703) | 0284f80 | 08:53 | website, crews |
| KAN-159 | 94ad09c (#673), e2bc811 (#683) | [49757808285](https://github.com/mrjithendar/moks-cms/actions/runs/49757808285), [49761245470](https://github.com/mrjithendar/moks-cms/actions/runs/49761245470) | d054a6b, 0f33136 | 09:03, 09:37 | website, crews |
| KAN-165 | 7abdeac (#671), 18ac4ab (#725) | [49757808285](https://github.com/mrjithendar/moks-cms/actions/runs/49757808285), [49805834357](https://github.com/mrjithendar/moks-cms/actions/runs/49805834357) | d054a6b, 18ac4ab | 09:03; #725 needed no rollout | website, crews; none (no image changed) |
| KAN-177 | d054a6b (#668) | [49757808285](https://github.com/mrjithendar/moks-cms/actions/runs/49757808285) | d054a6b | 09:03 | website, crews |
| KAN-179 | 2c0b941 (#672), 0f33136 (#684) | [49757808285](https://github.com/mrjithendar/moks-cms/actions/runs/49757808285), [49761245470](https://github.com/mrjithendar/moks-cms/actions/runs/49761245470) | d054a6b, 0f33136 | 09:03, 09:37 | website, crews |
| KAN-164 | edd4e6d (#679), d967718 (#686), c6fe744 (#716), 8819b2f (#728) | [49759458001](https://github.com/mrjithendar/moks-cms/actions/runs/49759458001), [49765745913](https://github.com/mrjithendar/moks-cms/actions/runs/49765745913), [49800116283](https://github.com/mrjithendar/moks-cms/actions/runs/49800116283), [49811649582](https://github.com/mrjithendar/moks-cms/actions/runs/49811649582) | cdf921f, a63893b, f53450e, 8819b2f | 09:17, 09:51, 12:58, 13:57 | website, crews |
| KAN-168 | c88763b (#682) | [49761245470](https://github.com/mrjithendar/moks-cms/actions/runs/49761245470) | 0f33136 | 09:37 | website, crews |
| KAN-160 | 5eb5a0e (#685), c9f5ba7 (#693), 2d72e1c (#704) | [49765745913](https://github.com/mrjithendar/moks-cms/actions/runs/49765745913), [49773535513](https://github.com/mrjithendar/moks-cms/actions/runs/49773535513), [49776363492](https://github.com/mrjithendar/moks-cms/actions/runs/49776363492) | a63893b, d692b17, c9009da | 09:51, 10:41, 10:56 | website, crews |
| KAN-173 | a63893b (#687) | [49765745913](https://github.com/mrjithendar/moks-cms/actions/runs/49765745913) | a63893b | 09:51 | website, crews |
| KAN-184 | 88fa371 (#675) | [49765745913](https://github.com/mrjithendar/moks-cms/actions/runs/49765745913) | a63893b | 09:51 | website, crews |
| KAN-170 | 4468b0a (#689), e0a6a1b (#712), 2feaaec (#724) | [49768301463](https://github.com/mrjithendar/moks-cms/actions/runs/49768301463), [49786802307](https://github.com/mrjithendar/moks-cms/actions/runs/49786802307), [49803807867](https://github.com/mrjithendar/moks-cms/actions/runs/49803807867) | 4468b0a, e0a6a1b, 2feaaec | 10:06, 11:43, 13:18 | website, crews; website; website |
| KAN-166 | 124e06b (#690) | [49770765727](https://github.com/mrjithendar/moks-cms/actions/runs/49770765727) | b4fb357 | 10:26 | website, crews |
| KAN-162 | 17424c4 (#698) | [49773535513](https://github.com/mrjithendar/moks-cms/actions/runs/49773535513) | d692b17 | 10:41 | website, crews |
| KAN-174 | c4359d1 (#694) | [49773535513](https://github.com/mrjithendar/moks-cms/actions/runs/49773535513) | d692b17 | 10:41 | website, crews |
| KAN-175 | c9f5ba7 (#693), c05e5b9 (#703), 74b7378 (#726), fc99a0a (#729) | [49773535513](https://github.com/mrjithendar/moks-cms/actions/runs/49773535513), [49793458845](https://github.com/mrjithendar/moks-cms/actions/runs/49793458845), [49806324235](https://github.com/mrjithendar/moks-cms/actions/runs/49806324235), [49816482025](https://github.com/mrjithendar/moks-cms/actions/runs/49816482025) (attempt 2) | d692b17, c05e5b9, 74b7378, fc99a0a | 10:41, 12:21, 13:30, 14:33 | website, crews |
| KAN-180 | eb73de2 (#692) | [49773535513](https://github.com/mrjithendar/moks-cms/actions/runs/49773535513) | d692b17 | 10:41 | website, crews |
| KAN-163 | 8fb06ba (#691) | [49779300547](https://github.com/mrjithendar/moks-cms/actions/runs/49779300547) | 979313d | 11:10 | website, crews |
| KAN-172 | 4f8b482 (#700) | [49783887486](https://github.com/mrjithendar/moks-cms/actions/runs/49783887486) | 28850bf | 11:33 | website, crews |
| KAN-181 | e0a6a1b (#712), 3320760 (#721), 94363f2 (#727) | [49786802307](https://github.com/mrjithendar/moks-cms/actions/runs/49786802307), [49805834357](https://github.com/mrjithendar/moks-cms/actions/runs/49805834357), [49809854039](https://github.com/mrjithendar/moks-cms/actions/runs/49809854039) | e0a6a1b, 18ac4ab, 94363f2 | 11:43; #721 needed no rollout; 13:48 | website; none (its own run was cancelled as superseded, no image changed); website |
| KAN-171 | c9f5ba7 (#693), e845fa5 (#701) | [49773535513](https://github.com/mrjithendar/moks-cms/actions/runs/49773535513), [49788801510](https://github.com/mrjithendar/moks-cms/actions/runs/49788801510) | d692b17, e845fa5 | 10:41, 11:54 | website, crews |
| KAN-176 | c9f5ba7 (#693), 2d72e1c (#704), 391b442 (#718), f53450e (#720), ec04942 (#722) | [49773535513](https://github.com/mrjithendar/moks-cms/actions/runs/49773535513), [49776363492](https://github.com/mrjithendar/moks-cms/actions/runs/49776363492), [49794664698](https://github.com/mrjithendar/moks-cms/actions/runs/49794664698), [49800116283](https://github.com/mrjithendar/moks-cms/actions/runs/49800116283), [49812857361](https://github.com/mrjithendar/moks-cms/actions/runs/49812857361) | d692b17, c9009da, 391b442, f53450e, ec04942 | 10:41, 10:56, 12:31, 12:58, 14:08 | website, crews; website for 391b442 and ec04942 |
| KAN-178 | none | none | none | none | none |

The last rollout is run 49824248167 (`57b741a`, website, 14:58 UTC). Version 3's digests (run 49800116283:
`moks-cms@sha256:b7a992a5…`, `moks-cms-runner@sha256:69efc12f…`, `moks-cms-lab@sha256:314b5ba8…`) have since been
replaced by the website and crews releases listed above; the lab image is unchanged.

## 3. Acceptance criteria per ticket

Each criterion of each ticket's Jira description, at the highest stage its evidence reaches. "CI" means a test that
fails on the old master and passes now runs in CI; for a criterion about code behaviour that is the strongest stage
until production exercises it.

### KAN-185 (09, P0) Isolated restore

| Criterion | Stage | Evidence or what is missing |
| --- | --- | --- |
| Report shows all tables and uploads match | Implemented, CI, deployed in code | `tests/backup-rehearsal-report.test.ts` (13) and the code rehearsal; the real archive is not restored (O1) |
| No production resource changed | By design, not yet exercised | Runbook isolates the namespace with a NetworkPolicy and a read-only R2 profile; holds once O1 is run as written |
| Evidence attached to Jira | Not done | KAN-185 has no attachment (Jira, 11:15 UTC); comes from O1 step 6 |

### KAN-165 (21, P1) Monitoring and alert delivery

| Criterion | Stage | Evidence or what is missing |
| --- | --- | --- |
| Test alert email received (owner confirms) | Owner action | Send test alert button deployed; webhook off until the token is set (O2) |
| Rules visible in Prometheus | Owner action | 30 editorial rules merged in k8s-deployments #136 and #139 (promtool SUCCESS); not applied until `terraform apply` (O2) |
| Ruleset blocks merge without checks | Owner action | `docs/engineering/master-ruleset.json` written and tested (`tests/master-ruleset.test.ts`); not imported (O6) |

### KAN-167 (22, P1) Responsive and end-to-end browser tests

| Criterion | Stage | Evidence or what is missing |
| --- | --- | --- |
| Job green on master | CI on pull requests | The job runs on pull requests only, by design; green on every merged head since #666 and on #703 (run 49780013599). It does not run on master pushes and is not required |
| Screenshots at six widths attached to Jira | Not done | Screenshots are uploaded as CI artifacts; none attached to KAN-167 |
| Production smoke at 375 and 1440 px | Owner action | O9 |
| Review section 4 (full workflow with failure scenarios) | Deployed `eb5f1aa` (run 49798171298, 12:47 UTC) | `tests/editorial-workflow-e2e.test.ts`: one topic from Discovery to Maintenance in isolation, the eleven failure scenarios, and no automatic publication with any of seven critical checks failed (gate on and off, before and after scheduling: 28 cases). It found and fixed a scheduled post whose checks went stale. Agent flows, real models, the real Lab and the public site are not covered |

### KAN-170 (23, P1) Reconciliation

| Criterion | Stage | Evidence or what is missing |
| --- | --- | --- |
| Inventory runs read-only against a copy and lists categories with ids | Implemented, CI, deployed | Run locally against PostgreSQL 16 through a SELECT-only role (tracker); not yet against a production copy |
| Calendar GET performs no writes | CI, deployed | `tests/editorial-inventory.test.ts` |
| Owner runs inventory read-only in production; report attached | Open | Read-only reconciliation done 11:00 to 11:14 UTC through the MCP read tools and attached to Jira (comment 10291); the inventory tool itself has not run in production (not exposed over MCP); owner decisions open (O3) |

### KAN-178 (26, P2) 72-hour validation

| Criterion | Stage | Evidence or what is missing |
| --- | --- | --- |
| Owner-approved plan | Not started | No plan document yet; outline in O11 |
| Report with real numbers | Not started | Needs the window |
| No auto-publication | Ready to hold | Human approval only mode deployed (KAN-162); the owner sets it before the window |

### KAN-181 (27, P2) This report

| Criterion | Stage | Evidence or what is missing |
| --- | --- | --- |
| No criterion marked passed without linked evidence | Implemented | `tests/enterprise-readiness-report.test.ts` fails without this report and refuses a Pass row without a link |

### All other tickets

| Key | Criterion | Stage | Evidence or what is missing |
| --- | --- | --- | --- |
| KAN-161 | Tests 1 and 2 contradicted and blocking | CI, deployed | 47 shared polarity cases; production draft pending |
| KAN-161 | Polarity pairs in TypeScript and Python | CI, deployed | `claim_polarity.json` in both suites |
| KAN-161 | Negative controls stay supported | CI, deployed | Same fixture |
| KAN-161 | Existing claim tests pass | CI | Every check green on #670 |
| KAN-164 | Tests 3, 4, 5 extract a quantity claim, unsupported and blocking with no evidence | Production verified | Read-only baseline over the site repository: 737 quantity claims, was 0 (Jira, 15:21 IST) |
| KAN-164 | MB vs GB, seconds vs minutes, percent vs points, GiB vs GB | CI, deployed | `quantities.json` (83 cases) in both suites |
| KAN-164 | Claim-pattern fixture green in both languages | CI | #679 green |
| KAN-164 | Review: quantity tied to its subject, property, component, environment, version, period and bound | Deployed `8819b2f` (#728, run 49811649582, 13:57 UTC) | First review's cases 1 to 3 and the second review's four give the expected verdicts on `fc99a0a`; association cases in TypeScript and Python (dataset association category, parity test) |
| KAN-169 | Decisions add up to raw candidates; mismatch fails the run | CI, deployed | Production blocked: finder paused (O4) |
| KAN-169 | Zero-result run shows a reason per source | CI, deployed | Same |
| KAN-169 | No decision dropped beyond 20 | CI, deployed | Server-side paging |
| KAN-172 | Low-credibility-only material claim blocked | CI, deployed | Next research run (O5) |
| KAN-172 | attribute() without support cannot mark verified | CI, deployed | Next research run (O5) |
| KAN-172 | Gate-off no longer hides missing mandatory evidence | CI, deployed | KAN-176's audit found no weakened assertion in #700's four dataset edits |
| KAN-175 | Opposite polarity or different quantities across sources recorded as a conflict | CI, deployed | Next research run (O5) |
| KAN-175 | A draft stating either side blocked until reviewed | CI, deployed | Next research run (O5) |
| KAN-175 | Other product or major version is not support | CI, deployed | Next research run (O5) |
| KAN-179 | Test 6 refused with an actionable reason | CI, deployed | Rule `artefact_badge` |
| KAN-179 | Agent visual crew refuses the same fixture | CI, deployed | `test_fake_evidence.py` |
| KAN-179 | Legitimate diagrams pass | CI, deployed | 60-case fixture |
| KAN-182 | Editing stored output flips to unverified | CI, deployed | Next Re-verify pending |
| KAN-182 | Imported unsigned record never shows pass | CI, deployed | Same |
| KAN-182 | v1 records render as partial attestation | CI, deployed | Same |
| KAN-184 | Every publish path refuses a critical blocker | CI, deployed | 21 tests, one per path |
| KAN-184 | UPDATE on audit rows fails | CI, deployed | Migration 0110 |
| KAN-184 | Pause and resume audit rolls back with a failed change | CI, deployed | Settings transaction |
| KAN-160 | 10 overlapping pairs found, 10 distinct not | CI, deployed | Shared fixture; production pending (O4) |
| KAN-163 | Every decision is one enum value with a reason | CI, deployed | `tests/editorial-decision.test.ts` |
| KAN-163 | No URL change or unpublish without a person | CI, deployed | Merge and retire only propose |
| KAN-166 | Review queue at its limit schedules nothing, with a reason | CI, deployed | Production read needs owner OK |
| KAN-166 | Two commits at once cannot exceed the cap | CI, deployed | Lock test |
| KAN-168 | First-person claim blocking without a matching approved experience | CI, deployed | Owner adds an experience |
| KAN-168 | Style guide per site via config | Deployed | jithendar.com #118 merged 09:35 UTC, deploy run succeeded |
| KAN-171 | Copied paragraph blocked | CI, deployed | Read-only baseline by the owner (O5) |
| KAN-171 | Generic intro flagged | CI, deployed | writing-quality-10 passes (a warning by design, asserted by writing-quality-14) |
| KAN-171 | Original Lab-backed article scores high | CI, deployed | Same |
| KAN-174 | Every writer requirement maps to an entry or a reason | CI, deployed | Production needs image budget (owner OK) |
| KAN-174 | Reused assets do not regenerate | CI, deployed | Same |
| KAN-177 | Resume after research makes zero new research calls | CI, deployed | `test_stage_checkpoints.py` |
| KAN-177 | Replayed relay request runs once | CI, deployed | `callback-idempotency.test.ts` |
| KAN-180 | Every run of the item appears with cost | CI, deployed | Owner opens a Timeline |
| KAN-180 | Renders at 375 px without sideways scroll | CI (browser) | Calendar e2e opens Timeline at every width |
| KAN-183 | Rollback restores text and the next run uses it | CI, deployed | Production blocked: no MCP skills tool |
| KAN-183 | No duplicate skill store for new edits | CI, deployed | Registry skills still change by code review |
| KAN-159 | Article cost covers its runs, failed included | CI, deployed | Per-article view needs admin sign-in |
| KAN-159 | Drift against LiteLLM reported | Deployed | First comparable drift point after the second daily reading (2026-12-17) |
| KAN-162 | Drain starts nothing new; running runs finish | CI, deployed | Owner OK to set Drain briefly (O7) |
| KAN-162 | Human approval only blocks auto-publish | CI, deployed | Same |
| KAN-173 | Cost per click only when clicks > 0 | CI, deployed | Results needs admin sign-in |
| KAN-176 | At least 100 cases, honest results, known failures linked | Merged and deployed | 198 cases; 198 pass, 0 expected fail on `fc99a0a`; 39 association cases also run through Python `check_support` in CI |

## 4. Remaining defects

| Id | Defect | Severity | Ticket | State |
| --- | --- | --- | --- | --- |
| D1 | A quantity was accepted as support when the number matched but the property (memory vs storage) or the component (server vs client) differed; the review's cases 1 to 3 gave *supported, high confidence, not blocking* | Critical (P0) | KAN-164 with KAN-175 | Fixed on master `c6fe744` (#716), checked in this review; release run 49798990011 running |
| D2 | Source credibility and mandatory evidence not enforced | P0 | KAN-172, PR #700 | Fixed and deployed (`4f8b482`, 11:33 UTC); production read waits on the next research run |
| D3 | Conflicting research sources not detected; an unquantified contradiction was not extracted (contradiction-08) | P0 | KAN-175, PR #703 | Fixed and deployed (`c05e5b9`, 12:21 UTC); production read waits on the next research run |
| D4 | Generic filler not flagged (writing-quality-10); copied paragraphs not blocked | P1 | KAN-171, PR #701 | Fixed and deployed (`e845fa5`, 11:54 UTC) |
| D5 | The 30 editorial rules (with `SeoDiscoveryAccountingError`, k8s-deployments #139) are merged in the cluster repository but not applied; Prometheus does not evaluate them until `terraform apply`. The KAN-165 tracker section still says #139 is a follow-up | P1 | KAN-165 | Owner step O2 |
| D6 | moks-cms now generates 31 editorial rules (`docs/seo/alerts-for-minikube-repo.yaml`); the cluster copy has 30 and lacks `EditorialEmergencyModeNotNormal` (KAN-162) | P2 | KAN-162 | Owner step O8 |
| D7 | Master has no required checks; the shared account merged #687, #693, #694 and #698 (and k8s-deployments #139) before CI on their last commit finished. All passed afterwards, but nothing stops a red merge | P1 (process) | KAN-165 | Owner step O6 |
| D8 | Tracker rows lagged Jira and git (KAN-163, 165, 167, 171, 172, 175, 177, 185) | P2 (docs) | Each ticket | Mostly brought up to date by the tickets' own tracker PRs (#709, #713, #717, #719); each ticket owns its row, and this report holds the state it checked |
| D9 | The 35 Git-managed items in review show pipeline state `calendar_created` (KAN-170 reconciliation, 11:14 UTC); not yet explained | P2 (to triage) | KAN-170 | Open question for engineering; read-only, nothing changed |
| D10 | PR #701 made writing-quality-10 pass on an originality warning, not a block (KAN-176 audit) | P1 | KAN-171 | Closed: KAN-171 documents the warning as the ticket's intended outcome, writing-quality-14 asserts it, and KAN-176's audit accepts it |
| D11 | A paraphrase carrying the same three numbers as its claim was judged to contradict it (found while building KAN-167's workflow test). Blocked wrongly, never passed wrongly | P2 | KAN-175 | Fixed: [#726](https://github.com/mrjithendar/moks-cms/pull/726) `74b7378`, deployed by run [49806324235](https://github.com/mrjithendar/moks-cms/actions/runs/49806324235), rollout 13:30 UTC; dataset cases added (154) |
| D12 | A quantity is accepted when it belongs to another entity (API vs worker), another infrastructure role (primary vs replica), another metric (latency vs error rate) or an earlier time ("was 30 s before the update", "is now 60 s"). The second review's four cases give *supported, high confidence, not blocking* on `c6fe744` in TypeScript and Python, reproduced in this review | Critical (P0) | KAN-164 with KAN-175; dataset KAN-176 | Fixed: [#728](https://github.com/mrjithendar/moks-cms/pull/728) `8819b2f` (deployed 13:57 UTC) and [#729](https://github.com/mrjithendar/moks-cms/pull/729) `fc99a0a` (deployed 14:33 UTC); cases in the dataset ([#722](https://github.com/mrjithendar/moks-cms/pull/722)); the four cases block on `ec04942` and on `fc99a0a`, re-checked in this review |

## 5. Owner actions

Each step is for the owner. No agent runs them. Steps that create content or spend budget need the owner's own
decision first; they are marked.

**O1. Restore the real archive in isolation (KAN-185, A5).** Runbook step 1 adds the pass and abort. Full commands are in docs/BACKUPS.md, "Recovery
rehearsal". From a workstation with `kubectl` (production context), `jq`, `openssl`, the AWS CLI with a read-only R2
profile, `mc`, and a checkout of moks-cms with `npm ci` done:
1. Step 1 of the runbook: set `ARCHIVE=jithendar-com-backup-2026-12-16-054642-full.zip` and `STARTED=$(date -u +%FT%TZ)`,
   create namespace `restore-rehearsal`, the `rehearsal-store` secret, and copy only `SETTINGS_ENCRYPTION_KEY`,
   `BETTER_AUTH_SECRET` and `ADMIN_BOOTSTRAP_TOKEN` into `rehearsal-env`.
2. Step 2: apply the NetworkPolicy and the postgres, minio and site pods; wait for Ready.
3. Step 3: copy the archive and its `.json` sidecar from R2 with the read-only profile into the rehearsal MinIO.
4. Step 4: open http://localhost:3000/setup through the port-forward, create the admin, turn the backup destination
   on with bucket `jithendar`, then Admin → Backups → the archive → Restore… (database and files, type RESTORE). The
   Details page must say Verified, signature valid, no error.
5. Step 5: download the plain copy, then run `npx tsx scripts/restore-rehearsal-report.ts --archive plain-copy.zip
   --database-url … --s3-endpoint http://localhost:9000 --bucket jithendar --started-at "$STARTED" --out
   rehearsal-report`. Exit 0 is a pass.
6. Step 6: attach `rehearsal-report/report.md` and `report.json` to KAN-185; copy archive, tables, files, RTO and RPO
   into production-readiness-report.md section 8.
7. Step 7: delete the namespace and the local copies (the plain copy holds personal data).

**O2. Turn on alert delivery (KAN-165, A6).** From k8s-deployments, as in
deploy/minikube/observability/prometheus/README.md, "Turn it on":
1. Put one random token in both Secrets without printing it:
   ```sh
   token="$(openssl rand -hex 32)"
   kubectl -n monitoring create secret generic alertmanager-webhook --from-literal=token="$token"
   kubectl -n jithendar create secret generic jithendar-com-alertmanager --from-literal=token="$token"
   unset token
   ```
2. `terraform -chdir=minikube-infrastructure apply -var-file=vars/mk4.tfvars`. This applies Alertmanager, the 30
   editorial rules (#136, #139) and the discard route for rules the web worker already emails.
3. `kubectl -n jithendar rollout restart deployment/jithendar-com` (the site reads the token).
4. Admin → Settings → Email & notifications → Send a test → **Send test alert**. Expect
   `[FIRING:1] MoksCmsTestAlert (test)` at the editorial alert recipients. If the answer names a problem (webhook
   off, token refused, no mail provider, no recipients), fix it and send again (three tests per ten minutes).
5. `kubectl -n monitoring exec deploy/alertmanager -- amtool alert add MoksCmsDeliveryTest severity=warning
   --annotation=summary="Delivery test" --alertmanager.url=http://localhost:9093`; expect
   `[FIRING:1] MoksCmsDeliveryTest (warning)` after about 30 seconds. If not,
   `kubectl -n monitoring logs deploy/alertmanager | grep -i notify` (401: the Secrets differ; 404: the site has no
   token or was not restarted; 503: mail provider failed).
6. Prometheus → Alerts lists the `jithendar-com-seo*`, `jithendar-com-news` and `jithendar-com-cache-bus` groups.
7. Reply on KAN-165 that both emails arrived.

**O3. Read the historical content inventory (KAN-170, A7).** Read only. Either over MCP
(`get_editorial_inventory`, seo:read), or by hand per docs/seo/EDITORIAL_AUTOMATION.md, "Editorial inventory": a
SELECT-only role, then `DATABASE_URL=postgres://inventory_ro:…@host/db npm run inventory:editorial -- --site-dir
../jithendar.com --out editorial-inventory`. Attach `report.md` to KAN-170 and decide each `owner` finding in the
admin. No code applies the plan. The reconciliation already on KAN-170 (Jira comment 10291) lists the decisions
waiting today: 9 Git articles marked ready in the repository but unscheduled in review, 2 topics published twice, 6
groups of overlapping drafts and 7 items past their slot. Nothing is deleted, regenerated, republished or
rescheduled for you.

**O4. One manual discovery or validation run (KAN-169, KAN-160).** Creates topics: owner's decision. Runbook step 2,
KAN-186. The finder
stays paused. If the owner starts one manual refresh, its Details list every candidate and the counts add up; a
manual topic that overlaps a published article shows `intent_overlap`.

**O5. Production reads after the next real draft (KAN-161, 168, 174, 177, 179, 182, 184, 159, 173, 180, 183).**
Producing a draft spends LiteLLM budget: owner's decision. After the next calendar draft: read its quality run
(polarity and quantity verdicts, first-person claims with `experience:<id>`), `list_media_jobs` (no artefact-like
image, unmet requirements with reasons), the How we tested box after a Re-verify (no "partial attestation"), and, on
the next real approval, the audit entry `seo.calendar.approve` with `blockersChecked: true`. Signed in as admin:
open one published item's Timeline and AI cost, compare its cost with Results → AI cost, open Results → Content
ROI, and open Your skills → "Versions, preview and roll back" on one skill (version 1 present). A resume of a real
failed draft (KAN-177) needs the owner's OK. Adding an approved experience (KAN-168) is the owner's own data.

**O6. Import the master ruleset (KAN-165, KAN-167, A3).** GitHub → mrjithendar/moks-cms → Settings → Rules →
Rulesets → New ruleset → Import a ruleset → `docs/engineering/master-ruleset.json`. Add `e2e (Calendar, six
widths)` as required once it has stayed green. Then a merge without green checks is refused.

**O7. Brief Drain test (KAN-162).** Owner's OK. Runbook step 5. Calendar → Emergency control → Drain (with a reason); a manual kickoff
is refused with 409 and a running run finishes; then set Normal.

**O8. Bring the cluster rules up to 31 (KAN-162, D6).** In k8s-deployments, replace the editorial block at the end
of `deploy/minikube/observability/prometheus/files/alerts.yml` with moks-cms `docs/seo/alerts-for-minikube-repo.yaml`
(as its README, "Editorial rules", says), let its promtool tests pass, merge, and apply with the `terraform apply` of
O2. Agents in this epic open no k8s-deployments pull requests.

**O9. Production smoke at 375 and 1440 px (KAN-167).** Read only: open the public home page and one article, and the
admin Calendar, at 375 px and 1440 px widths; confirm no sideways scroll. Attach two screenshots to KAN-167.

**O10. Human evaluation of 20 technical drafts (A8).** Needs 20 drafts, which spends budget: owner's decision on how
many runs and the cap. Rubric, record table, pass and abort: [final-acceptance-runbook.md](final-acceptance-runbook.md),
step 3. Record the scores on [KAN-187](https://jithendardharmapuri.atlassian.net/browse/KAN-187).

**O11. Approve and start the 72-hour observation (KAN-178, A9).** Must not start without the owner's explicit OK. The
plan for approval is [72h-validation-plan.md](72h-validation-plan.md) (runbook step 7). It holds: scope (which flows run), a LiteLLM cap, number of topics, success criteria (no auto
publication, no unexplained discovery outcome, no duplicate publication, no critical blocker bypassed, alerts
delivered), abort conditions (any of those fails, spend reaches the cap), and the rollback (Emergency control →
Drain or Stop). Before the window: O2 done, mode set to Human approval only. During: read runs, spend and alerts over
MCP at fixed times. After: a report with the real numbers on KAN-178.

## 6. Production dependencies and limits

- The topic finder is paused by the owner (2026-12-15), and editorial automation has been paused since 2026-12-15
  16:28 UTC. Discovery, scheduling, research and crew checks (KAN-169, 166, 172, 175, 161 and others) wait on O4 and O5.
- `get_editorial_inventory` is now offered over the site's MCP server (seen 2026-12-16 11:29 UTC); running it is O3.
- The live per-run cap stays 1 and automatic retries stay off (owner's choices).
- Automatic publishing stays off; no agent may turn it on.
- Production verification of most tickets needs a new draft, which spends LiteLLM budget (O5).
- Phase 07 evaluation numbers arrive 2026-12-20 (routine); KAN-149 stays open until then.
- The site's MCP server has no skills tool and does not return the verification summary or per-article cost, so
  several checks need an admin sign-in.
- Browser tests run in CI only; the agent sandbox cannot download Playwright browsers.
- Model-judged quality cases (Editorial Quality Reviewer, Visual Auditor) are not in CI; a runner would be
  owner-triggered under a LiteLLM limit and is not built.

## 7. Change log of this report

- Version 1, 2026-12-16 11:40 UTC, checked on master `28850bf`; rebased on `00bd182` with KAN-170's reconciliation
  (A7, D9) and KAN-176's audit (D10). Merged as e0a6a1b (#712).
- Version 2, 2026-12-16 12:50 UTC, checked on master `c6fe744`: KAN-171, KAN-172, KAN-175 deployed; KAN-164 (#716)
  and KAN-167 part 2 (#714) merged and releasing. D1 to D4 fixed, D10 closed, D11 added. Then the second review
  (12:51 UTC) reported four new critical cases, reproduced here in both checkers (D12): A1, A2, B1 and B5 Fail.
- Version 3, 2026-12-16 13:10 UTC, checked on master `f53450e`: release verification added (section 2a); KAN-164 and
  KAN-167 part 2 deployed; Jira statuses re-read and in agreement; D12 (second review's four cases) open.
- Version 3.1, 2026-12-16 13:15 UTC: the final acceptance steps of the second review's section 6 are prepared, not
  run, in [final-acceptance-runbook.md](final-acceptance-runbook.md) and [72h-validation-plan.md](72h-validation-plan.md)
  (D-401); subtasks KAN-186 and KAN-187 created. No criterion changed state.
- Version 3.2, 2026-12-16 13:35 UTC, checked on master `74b7378`: KAN-170's overdue fix (#724) and KAN-175's D11 fix
  (#726) deployed; KAN-165's rule comparison script (#725) needs no image. D11 fixed; dataset 154 of 154. D12 still
  reproduces on `74b7378` in both checkers; A1, A2, B1, B5 stay Fail.
- Version 3.3, 2026-12-16 16:00 UTC, checked on master `57b741a`: the second review's fixes deployed (KAN-164 #728,
  KAN-176 #722, KAN-175 #729, whose release needed a re-run after a registry error) and the runbooks merged (#727).
  D12 fixed: its four cases block in TypeScript and are not supported in Python; dataset 198 of 198. A1 and B5 Pass;
  A2 and B1 Open (no open P0 defect; KAN-185's restore and the production checks remain). Verdict stays Not ready.
