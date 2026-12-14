## D-278 MCP topics are validated first; calendar topics never validated can be validated (KAN-115, 2026-12-14)

- **Context.** Three lab test topics added with the admin MCP tool `add_calendar_topic` sat on Topics as "planned"
  and were never validated. The tool wrote an unscheduled calendar item directly (`mcpCalendarAdd` →
  `createItemWithMeta`); D-196 moved the Calendar page's Add an item to validation first but left this tool as it
  was. D-217 then gave the item a linked topic (status `scheduled`, validation `new`, `selected_by` calendar), and the
  validation flows take only topics with status `new`: Topics → bulk Validate answered "None of the selected topics can
  be validated", and the single Validate started a run with nothing to claim.
- **Decision 1: MCP add validates first.** `add_calendar_topic` goes the Calendar page's way: `addManualTopic` stores
  a person's topic (source manual, `signals.manual` with category, notes, keyword) and `validate_calendar_topic_flow`
  starts now. Valid → D-196 puts it on the calendar at the next free slot and drafts it; invalid → Topics → Invalid
  with the reason. A title matching a calendar item or a post is still refused (409); one already among the topics is
  refused by `addManualTopic`. The answer is the topic (`topic`: id, validation, reason, Topics link) and `run_id`, no
  `item`. When the agent cannot start the run, the topic is kept and the next validation run takes it.
  `update_calendar_topic` also takes such a topic's id while it is off the calendar (Topics → Edit → Save words, and
  `signals.manual` notes/keyword). The tool still never sends a date.
- **Decision 2: validate a linked topic.** Topics → Validate (row button and bulk) accepts a linked topic that is not
  valid and whose item never started (suggested/approved, no post, pipeline `calendar_created`/`topic_selected`, no open
  draft) and is not a Git article (D-223). `returnLinkedForValidation` (lib/editorial/calendar-topics.ts), in one
  transaction, drops the item (as Delete does) and makes the topic `new`/`new` with no calendar item and
  `signals.manual` from the item (date and time only when today or later), then the flow starts. Valid, it comes back
  as a person's topic on that date (D-196); the item's history gets "cancelled" with the reason, the audit log
  `editorial.topic.to_validation`. One that started meanwhile is left and reported.
- **Not changed.** Other producers that write the calendar directly (Keywords → Draft new article, Ask the Blog,
  Promotion, the automatic ideas) and D-217 linking; publication's "topic validated" requirement.
- **Follow-up: a person can add a deleted topic again.** A deleted topic keeps its row and fingerprint so discovery
  never finds it again (D-213), and that also refused a person's add of the same title (MCP or Calendar page). Now
  `addManualTopic` sets aside a topic deleted for good (fingerprint `readded:<id>`, row kept, audit
  `editorial.topic.readded`) and adds it fresh; one in the trash without an article is first deleted for good, as Topics
  → Delete forever does. One in the trash with an article is refused: restore it there.
