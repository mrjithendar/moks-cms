## Calendar publication through publish_flow and the editorial lifecycle (D-181, 2026-12-06)

- **Why.** Owner brief "Phase 8". Owner answers: "Require a person's approval to publish" on at release (switchable);
  every calendar item needs validation or a person's override with a reason.
- **What changed.**
  - Web: `src/lib/editorial/eligibility.ts` (seven requirements, `canApprove`, Phase 7's `qualityGate`/`visualAuditGate`),
    `publication.ts` (approve, reject, mark validated, cancel, retry, verify again; one approval for both reviews with
    `approveQuality` and `approvalFromQualityReview`; `calendarPublishGate` for people's
    saves; `publishDue`, claim, publish, fail, verify, sweep; the panel's view), `publication-callbacks.ts`,
    `lifecycle.ts` (five fields, transitions, derivation, sync, history), `posts.ts` (the gate in `updatePost`,
    `publishScheduledPost`, calendar posts routed to `publishDue`), `publishing.ts` (old automatic gate removed),
    `pipeline.ts` (scheduling checks eligibility, tick syncs and sweeps), `policy.ts`/`settings.ts` (`requireApproval`),
    `overview.ts`, `metrics.ts`, `seo-agent/client.ts` (`startPublication`), internal-server routes, the admin route
    `api/admin/editorial/items/[id]/publication`, `PublicationPanel` in Pipeline, the setting in Publishing &
    scheduling, user guide and settings rows.
  - seo-agent: `app/flows/publish.py` (calendar mode: claim, publish, verify), `app/flows/__init__.py`
    (`check_kickoff`, `_publish_admits`), `app/runs.py` (`FlowSpec.admits`, trigger words), `app/state.py`
    (`PublishInput` modes, trigger `publication`), `app/services/publication.py`, `app/main.py` (start endpoint),
    `app/webapp.py` (three callbacks).
  - Migration `0078_publication_lifecycle.sql` (+ rollback): `editorial_content_hash`, the five state columns,
    approval, rejection, override, cancellation and URL columns, `seo_lifecycle_events`, `seo_publications`, the
    trigger CHECK, backfill.
  - Tests: `tests/editorial-publication.test.ts` (30), fixtures in editorial-automation, seo-intel-cms and
    post-duplicates now validate and approve; seo-agent `test_flows.py` (calendar mode, trigger binding),
    `test_contract.py`.
  - Docs: EDITORIAL_AUTOMATION "Publication and lifecycle", FLOWS publish_flow calendar mode, DECISIONS D-181, AGENTS
    rule 10.
- **Commands run.** See the PR body for the final numbers.
- **Open issues.** Items that did not come through
  validate_calendar_topic_flow (news topics, items a person added, calendar items from before D-178) need "Mark topic
  validated" with a reason before they can be scheduled or published.
