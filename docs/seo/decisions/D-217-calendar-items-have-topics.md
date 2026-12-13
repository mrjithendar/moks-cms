## D-217 Every calendar item has a topic (2026-12-13, KAN-104)

- **Problem.** Topics lists `seo_topic_candidates`. A calendar item reached Topics only when a topic flow scheduled it
  (D-178). Items written to the calendar directly had no topic: editorial ideas, a person's items (Calendar form, MCP
  `add_calendar_topic`), articles pushed from Git (D-199), Ask the Blog and Promotion ideas, ML and Analytics ideas. On
  2026-12-13 the Calendar showed three scheduled items and Topics "Scheduled 2" (the Terraform & IaC editorial idea had
  no topic), and the Git article "Planning a Lab Sandbox…" was not in Topics at all. The owner asked that every calendar
  item has a topic.
- **Decision.** `linkCalendarTopics` (`src/lib/editorial/calendar-topics.ts`), first step of the worker's editorial tick,
  gives each calendar item without a topic a linked one:
  - status `scheduled`, `calendar_id` the item, so `stageOf` follows the item as for any scheduled topic (planned,
    drafting, approved, review, scheduled, published, removed); Delete / Change schedule / Regenerate act on the item;
  - source `{ kind: "calendar", ref: <the item's brief source, or "editorial"> }`, `signals.calendar` the brief (as
    D-208), title fingerprint (or `calendar:<item id>` when another topic has it), first/last seen = the item's creation;
  - `validation_status` stays `new`, with an explanation that it was not validated as a topic. Publication's "topic
    validated" requirement reads the linked topic (lifecycle.ts `candidate_validation`); `new` keeps it exactly as it was
    for an item without a topic. The validation flows only take topics with status `new`, so nothing validates it.
  - Left alone: dropped/cancelled items, and the items D-208 returns to Topics (undated, never started, not a person's
    or Git's), which become a new topic there instead.
  - Writes only topics, never the item, so it also runs while automatic work is paused. 50 items a tick; the backfill of
    existing items happens on the first ticks after release.
- **Consequence.** Topics' counts match the Calendar's. Published items that never had a topic (e.g. vLLM, SSH hardening,
  LLMOps, cert-manager) now appear under Published.
