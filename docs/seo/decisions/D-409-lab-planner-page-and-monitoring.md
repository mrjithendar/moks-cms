## D-409 One Lab planner for CrewAI, a live Lab page and Lab alerts (KAN-196, KAN-197, 2026-12-16)

- **Why.** Phases 23 and 24 of the Lab plan (KAN-188): CrewAI's four ways into the Lab (draft_topic_flow's marked
  blocks, the writer's capture_output tool, the Git import check in add_images_to_draft_flow, and
  reverify_published_flow) each called the Lab their own way, the writer never saw the Lab's real result of a failed
  command, and the admin had no view of the Lab worker or its queue and no alerts for it.
- **Decision.**
  1. **Planner** (`seo-agent/app/flows/lab_plan.py`). Every check is planned the same way whatever its source: target
     `linux-lab`, each block's mode, the approved recipe it matches (Phase 21's registry when present; until then the
     Lab's tool list, with shell builtins and coreutils needing none), what is unsupported and why, and the run budget
     (`SEO_LAB_MAX_COMMANDS`). The plan is recorded on the step (`lab_plan`); the Lab still decides what it runs.
  2. **Writer feedback.** When validation fails, the Lab's real results of the failed blocks (exit code and the Lab's
     own redacted output, at most 5 lines of 400 characters) go back to the writer, only while an attempt remains
     (draft_topic_flow's `MAX_ATTEMPTS`, so at most one correction). A block the Lab never ran gives no feedback;
     nothing is invented.
  3. **Invalidation.** A verification record whose command is no longer in the draft stops being a pass
     (`needs_human_verification`, new checksum) before anything runs, so a changed draft is verified again before QA.
     Evidence signed for another revision is not used.
  4. **Countersign.** Each run's signed evidence (D-408) is sent to the CMS once, with the captures its blocks stored;
     the countersigned row's id goes on the records. A refusal or an unreachable CMS leaves the v2 attestation.
  5. **Editorial automation unchanged.** Nothing here publishes, schedules, approves or changes a queued job, a live
     post or a publishing setting, and find_content_topics_flow is not touched; the only new web call is the
     countersign. Tests check that no editorial write is made.
  6. **Lab page.** Settings → AI & SEO → Lab gains four expandable sections above the settings (no tabs): Worker and
     target, Queue (with plain waiting reasons), Signed evidence (week counts, refusal reasons, latest rows) and
     Monitoring. It reads `GET /internal/lab/status` (agent token; nodes by `moks.io/workload=lab`, Lab Jobs by label)
     and the evidence table. No address, Job spec, environment, password, SSH or RDP key or token is returned or shown;
     the web app also drops any credential-like field before rendering. Desktop access is a link to an https access
     gateway (`LAB_DESKTOP_URL`) shown only without credentials, query or fragment; nothing is stored.
  7. **Metrics and alerts.** New metrics: `seo_lab_target_ready` (1 ready, 0 not, -1 unknown), `seo_lab_runs_in_flight`,
     `seo_lab_evidence_total{result,reason}` (seo-agent) and `moks_lab_evidence_total{result,reason}` (web). Alert
     rules (LabNodeUnavailable, LabQueueBacklog, LabJobFailures, LabEvidenceRejected) belong in `k8s-deployments` and
     are proposed there, not added from this repository.
- **Needs.** RBAC for the seo-agent to list nodes (`get`, `list` on `nodes`); without it the target reads `unknown`.
  The page has no pause, resume or cancel actions yet, so there is nothing to audit; adding one must write the audit
  log.
