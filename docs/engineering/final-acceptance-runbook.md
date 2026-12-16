# Final acceptance runbook: epic KAN-158

KAN-181 (requirement 27) and KAN-178 (requirement 26), decision D-401. Prepared 2026-12-16 on master `f53450e`.
Nothing in this file has been run. Every step below changes production state, spends budget or needs a credential
that only the owner holds, so each one starts only when the owner says so. The readiness report
([enterprise-readiness-report.md](enterprise-readiness-report.md)) records the result of each step against its
final acceptance criterion; this file says how to run it.

Rules for every step:

- Automatic publishing stays off. Before any step that can create content, set Editorial → Calendar → Emergency
  control to **Human approval only** and note the mode it was in, so it can be set back.
- No paid competitor data. DataForSEO's interval in Editorial Settings → Topic Discovery stays empty.
- All model calls go through LiteLLM. Its budget is not changed by any step here.
- No Kubernetes change except the throwaway namespace of step 1, which the owner creates and deletes.
- No production content is edited, deleted or republished. Drafts made for an evaluation are rejected or left in
  review, never approved for publication by this runbook.
- Read production with the MCP read tools (`list_flow_runs`, `get_flow_run`, `list_calendar`, `list_review_queue`,
  `get_llm_usage`, `get_editorial_inventory`, `get_post`, `list_media_jobs`, `get_backup_status`) and attach what they
  return to the ticket. A step that could not be checked is recorded as not checked, with the reason.

Order: step 5 (emergency control) first, because the others rely on Human approval only and Drain working. Step 1
needs nothing else. Steps 2, 3, 4 and 6 need the second independent review's factual defect (D12 in the report)
fixed and deployed first, or the drafts they produce are judged by a checker known to accept the wrong figure.
Step 7 comes last.

| Step | Criterion | Ticket | Spends budget | Changes production | Jira for the record |
| --- | --- | --- | --- | --- | --- |
| 1 | A5 isolated restore of the real backup | KAN-185 | No (R2 read, cluster time) | No (own namespace) | KAN-185 |
| 2 | Controlled Topic Finder restart | KAN-169, KAN-160, KAN-166 | Small (validation model calls; X request cap) | Creates topics | [KAN-186](https://jithendardharmapuri.atlassian.net/browse/KAN-186) |
| 3 | A8 human evaluation of 20 technical drafts | KAN-181 | Yes (20 drafts) | Creates drafts | [KAN-187](https://jithendardharmapuri.atlassian.net/browse/KAN-187) |
| 4 | Signed Lab evidence validation | KAN-182 | Lab run time | Updates a post's lab record | KAN-182 |
| 5 | Emergency control testing | KAN-162 | No | Mode changes, audited | KAN-162 |
| 6 | Workflow interruption and recovery | KAN-177, KAN-180, KAN-184 | One draft | Stops and resumes one draft | KAN-177 |
| 7 | A9 72-hour controlled observation | KAN-178 | Yes, under a cap | Runs the editorial lifecycle | KAN-178 |

## Step 1. Isolated restore of the actual production backup

**Runbook.** [docs/BACKUPS.md, "Recovery rehearsal"](../BACKUPS.md#recovery-rehearsal), steps 1 to 7, on the archive
`jithendar-com-backup-2026-12-16-054642-full.zip` (305 MB, R2, verified) or a newer full backup. The rehearsal runs
in its own namespace `restore-rehearsal` with its own PostgreSQL and MinIO on throwaway volumes and a NetworkPolicy
that lets its pods reach only each other and DNS. It never receives production's database or bucket credentials.

**Needs from the owner.** A workstation with `kubectl` on the production context, `jq`, `openssl`, the AWS CLI with a
read-only R2 profile, the MinIO client `mc` and a moks-cms checkout (`npm ci` once); about an hour. The owner creates
the namespace, copies the three keys a restore needs (step 1 of the runbook) and deletes the namespace at the end.

**Pass.** All of these:

- `npx tsx scripts/restore-rehearsal-report.ts ...` (runbook step 5) exits 0.
- Every table's row count equals `manifest.json`; only `audit_log`, `backup_run`, `job` and (by one) `user` are
  larger, and any `--allow-growth` carries a written reason.
- Every restored file's SHA-256 matches its `checksums/SHA256SUMS` line; the plain copy's checksums all match.
- The restore's `backup_run` record is completed, signed and verified.
- RTO and RPO are recorded from the report.
- Production is untouched: its audit log has no restore entry for the window, and `kubectl -n restore-rehearsal get
  networkpolicy` showed the isolation policy before the restore.

**Abort.** The report exits 2; a restore is refused for a key mismatch (copy the key again, as the runbook says); any
command would point at the `jithendar` namespace other than the read of `jithendar-com-env`.

**Record.** `rehearsal-report/report.md` and `report.json` on KAN-185; the summary lines (archive, tables, files,
RTO, RPO) in `docs/engineering/production-readiness-report.md` section 8; report row A5.

## Step 2. Controlled Topic Finder restart

The owner stopped the topic finder (`find_content_topics_flow`) on 2026-12-15; it stays off until the owner decides
otherwise. This step is one supervised manual run of each stage, read back, before any schedule is switched on.

**Runbook.** Reuses the Calendar's own buttons (Editorial → Calendar → Run Automation) and the checks written for
KAN-169, KAN-160 and KAN-166 in [enterprise-hardening-progress.md](enterprise-hardening-progress.md).

1. Emergency control: Human approval only (step 5 done). Editorial Settings → Topic Discovery: DataForSEO interval
   empty; note X's remaining monthly request allowance. The live per-run cap stays 1.
2. Run Automation → Run Topic Discovery, once. Read the run with `get_flow_run`: every raw candidate has exactly one
   decision (created, merged_into, duplicate_of, seen_before, already_covered, no_demand, unusable, over_cap,
   source_error) and the counts add up per source; a run that finds nothing says why (KAN-169).
3. Run Automation → Run Topic Validation, once. A topic that overlaps a published article shows `intent_overlap` and
   its reason (KAN-160).
4. Run Automation → Run Scheduling, once. The run's `result.capacity` names the cap that applied and every input
   (KAN-166); nothing is scheduled to publish by itself.
5. Leave the finder's schedule off. Switching it back on is a separate decision for the owner after this step passes.

**Needs from the owner.** An OK to create topics (discovery and validation) and to use X requests; a few minutes of
validation model calls through LiteLLM; the decision whether the schedule goes back on afterwards.

**Pass.** All of these:

- Discovery: decisions account for 100% of raw candidates, per source; no topic duplicates a published or scheduled
  article; failing sources are reported with their back-off and do not stop the others.
- Validation: every new topic has a validation outcome and a reason; overlaps are flagged, not silently created.
- Scheduling: at most the live cap of 1 is scheduled per run; capacity reason recorded; no item is published.
- DataForSEO spend for the window is $0; LiteLLM spend matches the validation runs (`get_llm_usage`).

**Abort.** Counts do not add up; a topic is stored without a decision; anything is published; spend appears for a
paid source. Rollback: Emergency control → Drain; the owner rejects the topics the run created; the schedule stays off.

**Record.** KAN-186 (subtask of KAN-181), with the run ids and the counts; report section 2 rows of KAN-169, KAN-160,
KAN-166 move to Production verified only on a pass.

## Step 3. Human evaluation of 20 technical drafts

**Runbook.** The rubric extends the one in [content-writing.md](content-writing.md#evaluation-2026-12-15) with the
epic's quality checks. Drafts come from the Calendar's normal Generate draft, one approved topic at a time.

1. Emergency control: Human approval only. D12 fixed and deployed (the report shows it).
2. Make one draft first. Read its AI cost (Results → AI cost, KAN-159) and set the evaluation cap to 20 times that
   cost plus a quarter. The owner approves the cap before the other 19.
3. The owner picks 20 approved topics that cover the formats (deep dive, tutorial, troubleshooting, comparison, news
   analysis at least two each).
4. For each draft, the reviewer fills one row of the record below, reading the draft beside its evidence (the
   draft's quality run and sources).
5. Every claim the reviewer judges differently from the quality gate becomes a regression case in KAN-176's dataset,
   without an expected-fail mark.
6. After scoring, the drafts stay in review or are rejected; none is approved for publication as part of this step.

Record (one row per draft, kept on KAN-187):

| Draft | Format | Factual claims checked | Unsupported or contradicted claims the gate passed | First-hand claims without author notes | Commands and versions correct | Answers the problem in the first paragraph | No filler or marketing wording | Images honest | Metadata accurate | Reviewer verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

**Needs from the owner.** The budget for 20 drafts (step 2 sets the cap), the topic list, and a reviewer with the
subject knowledge to check commands and versions (the owner or someone the owner names).

**Pass.** All of these:

- 20 drafts scored, each row complete.
- Zero drafts in which the quality gate passed a claim the reviewer found unsupported or contradicted (a critical
  factual escape).
- Zero invented first-hand experience.
- At least 18 of 20 pass every other column; each failure has a filed defect or dataset case.
- Total spend within the cap (`get_llm_usage`).

**Abort.** A critical factual escape in any draft stops the evaluation; it becomes a P0 defect against KAN-164 or
KAN-175 and the evaluation restarts after the fix is deployed. Spend reaching the cap stops it too.

**Record.** KAN-187 (subtask of KAN-181) holds the filled table; report row A8.

## Step 4. Signed Lab evidence validation

**Runbook.** KAN-182's production check in [enterprise-hardening-progress.md](enterprise-hardening-progress.md)
(section "KAN-182"); the reproduce action is the existing Re-verify (D-291).

1. Pick two published posts whose How we tested box shows "partial attestation" (version 1 records), and note the
   current value of `moks_lab_attestation_failures_total`.
2. Press Re-verify on each (one at a time).
3. Read each post's public How we tested box and its lab record.

**Needs from the owner.** An OK to run the Lab on two posts (lab job time; the post text does not change).

**Pass.** Both posts show the signed facts (output checksum, runtime facts from the lab manager's own Job, the article
and draft ids), no "partial attestation" label, and wording about where examples ran only from signed facts;
`moks_lab_attestation_failures_total` does not increase.

**Abort.** A failure counter increase or a pass shown for a record that does not verify: stop and open a P0 on
KAN-182. Rollback: revert PR #676; passes then show "Needs a person to check" until the next lab run.

**Record.** KAN-182: the two post paths, before and after screenshots of the box, the counter readings.

## Step 5. Emergency control testing

**Runbook.** KAN-162 (D-395) and owner action O7 in the readiness report. The panel is Editorial → Calendar →
Emergency control (admins only; every change asks for confirmation and a reason).

1. Note the current mode and confirm no run is going (`list_flow_runs`).
2. Set **Drain** with a reason. Press Run Automation → Run Topic Discovery: it must be refused (409) with the
   reason shown. Discovery spends nothing with DataForSEO off, so a failed refusal costs no budget.
3. Set **Human approval only**. Confirm no item is scheduled or published by the automation (`list_calendar`).
4. Set **Stop** only while no run is going (Stop cancels running runs at the next stage boundary).
5. Set the mode back to the one noted in 1.
6. Read the audit log and the metrics.

**Needs from the owner.** An OK for a few minutes of changed mode, and the reason text for each change.

**Pass.** All of these:

- Each change has one `editorial.mode` audit entry with the reason, in order.
- `seo_editorial_mode{mode}` and `seo_editorial_mode_changed_timestamp_seconds` follow each change.
- The kickoff under Drain is refused with 409; nothing starts.
- Under Human approval only nothing is scheduled or published by the automation.
- The final mode equals the noted one.
- With the cluster rules in place (owner action O8), `EditorialEmergencyModeNotNormal` is listed in Prometheus; it
  fires only after 24 hours, so this step does not wait for it.

**Abort.** A run starts under Drain or Stop: set Stop, open a P0 on KAN-162. Rollback is the mode switch itself.

**Record.** KAN-162: audit entries, metric readings, the refused request's message.

## Step 6. Workflow interruption and recovery

**Runbook.** KAN-177 (D-391) for resume from the failed stage, KAN-180 for the run timeline, KAN-184 for approval
integrity. Resume works only on a draft whose status is failed (`generation_failed`) after a stage finished.

1. Use the next real failed draft if one exists (`list_calendar`, draft failed). Otherwise, during one of step 3's
   drafts, set Emergency control → Stop after research has finished and writing has started (the run's timeline
   shows the stages). Note whether the item then shows as failed with "Resume from failed stage" offered. If it shows
   as cancelled instead, record that, set the mode back, and keep the resume check for the next real failure.
2. Set the mode back (to Human approval only).
3. Press Resume from failed stage once; then press it again at once.
4. Read the new run (`get_flow_run`) and the audit log.

**Needs from the owner.** An OK for one draft's spend and for the brief Stop.

**Pass.** All of these:

- The second press is refused ("already being resumed"); one run starts; one `calendar.resume` audit entry.
- The run reuses the research checkpoint when the inputs hash matches: zero research tokens for that run in
  `get_llm_usage`, and the timeline shows research skipped from the checkpoint.
- The draft finishes or fails with a reason; no duplicate draft, calendar item or publication.
- Approvals of the interrupted text, if any, lapse (content hash changed).

**Abort.** Two runs start, research is paid twice, or a duplicate draft appears: open a P0 on KAN-177.

**Record.** KAN-177: run ids, token readings, audit entries; report section 2 rows of KAN-177 and KAN-180.

## Step 7. 72-hour controlled production observation

**Runbook.** [72h-validation-plan.md](72h-validation-plan.md) (KAN-178). It does not start without the owner's
explicit OK, given in words, after steps 1 to 6 have their results recorded.

**Needs from the owner.** Approval of the plan's scope, budget cap and topic count; the start time; someone to read
the alerts during the window.

**Pass.** As the plan's success criteria; report row A9.
