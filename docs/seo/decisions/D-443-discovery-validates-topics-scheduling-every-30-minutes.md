## D-443 Discovery validates what it finds, Invalid topics list, scheduling every 30 minutes (KAN-239, child of KAN-188, 2026-12-17)

- **Why.** The owner asked for the topic finder and the validator to be one step: only topics validation accepted
  should reach the calendar, the rest should wait in an Invalid topics list in admin to delete or revalidate, and
  ranking and scheduling should keep their logic but run every 30 minutes. Research, writing, images, quality checks,
  human approval, publishing and verification were to stay as they are.
- **What changed.**
  - `seo-agent/app/flows/topic_validation.py` (new): the validation phases (claim, RAG overlap, Editorial Strategist
    review, store) moved out of `validate_calendar_topic.py` unchanged, so both flows run the same code.
  - `find_content_topics_flow` gains a `validate` step after `store`: up to 3 claims of 10 topics, through the same web
    callbacks and claim lease. A validation error, or the LLM budget running out, never fails discovery; what is left
    is reported as `pending_validation`, so the existing event trigger starts `validate_calendar_topic_flow` for it.
    When everything was validated, `valid_waiting` starts `schedule_topic_flow` as before.
  - `validate_calendar_topic_flow` stays for a person's Validate / Revalidate and for leftovers.
  - Calendar: a new status bucket, Invalid topics (stages invalid, held, validation error), out of the default list
    (Open items), which now shows only validated topics and calendar items; New Topics is not-validated only, Failed is
    failed drafts and checks, Closed loses invalid. Row actions already there: Revalidate (renamed from Validate
    again), Add anyway (audited override, Phase 05), Reject, Delete.
  - Migration 0142 adds the built-in schedule `schedule-topics` (`*/30 * * * *`, UTC) for `schedule_topic_flow`, unless
    a schedule for that flow already exists. A precheck in the dispatcher (`schedule_precheck`, the web's
    `POST /editorial/topics/schedule/candidates` with `peek: true`, read only) skips the slot, with the reason, while no
    valid topic waits for a date or while editorial automation is paused, so it starts no pod and spends nothing.
- **Not changed.** Ranking weights, the per-run cap (live 1, code default 5), capacity limits and slot choice;
  everything from research onward. No new LLM call: discovery uses the validator's existing agent and budget.
  `find_content_topics_flow` stays off in production and the editorial pause stays on (the owner's calls).
- **Open (owner's call).** Whether the 30-minute run should schedule only into free publication slots beyond today's
  capacity rules; remembering rejected topics so discovery never brings them back; whether discovery should drop
  duplicates before validating. Not done here.
- **Tests.** `seo-agent/tests/test_find_content_topics.py` (5 KAN-239 cases), `seo-agent/tests/test_console.py`
  (precheck), `seo-agent/tests/test_validate_calendar_topic.py` (unchanged, passes on the moved code),
  `tests/editorial-topic-flows.test.ts` (peek), `tests/editorial-workspace.test.ts` (Invalid topics bucket, default
  list), `tests/crewai-console-config.test.ts` (15 built-in schedules).
- **Rollback.** Revert the commit and apply `src/db/rollback/0142_schedule_topics_every_30_minutes.down.sql`. Topics
  already validated or scheduled keep their state.
