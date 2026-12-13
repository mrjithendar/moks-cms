## D-213 Topics lists every topic by one lifecycle stage, with delete, archive and bulk actions (2026-12-13, KAN-63)

- **Problem.** Editorial calendar → Topics showed one validation status at a time (New, Valid, Invalid, Held, Failed,
  On the calendar, Rejected), at most 200 topics, with no search, sort or way to act on several. Once a topic was on
  the calendar the list could not say whether its draft was being written, waiting for review or published, and
  deleting a topic, changing its date or regenerating its draft meant finding its calendar entry first. The owner asked
  (KAN-63, plan approved 2026-12-13) for all topics in one list with filters Scheduled / Invalid / Valid / Not validated
  / Ready to review / Published, and for edit, validate, delete, regenerate draft and change schedule from the row.
- **Decision.**
  - **One stage per topic** (`src/lib/editorial/topic-lifecycle.ts` `stageOf`): from the topic's status and validation
    status while it is a topic, then from its calendar item (pipeline state, post status) once it is on the calendar:
    not validated, valid, invalid, held, failed, rejected, routed, expired, removed (its calendar entry was deleted),
    planned, drafting, draft failed, approved, scheduled, ready to review, published, archived. Each stage belongs to
    exactly one filter (`TOPIC_FILTERS`), so All is their sum: Not validated, Valid, Invalid, Scheduled (planned,
    drafting, draft failed, approved, scheduled), Ready to review (`ready_for_review`, `validation_failed`), Published,
    and under More: Held, Validation failed, Rejected (with removed), Sent to update an article, Expired, Archived.
  - **Addresses** `?status=all|not_validated|valid|invalid|scheduled|review|published|held|failed|rejected|routed|expired|archived`;
    the old `?status=new` opens Not validated. Other pages link to these ids (the calendar's overview): keep them.
    Also `q` (title, improved title, keywords), `source`, `category`, `from`/`to` (first seen), `sort`
    (seen, newest, score, publish), `page` (50 a page). The newest 5,000 topics by last seen are read; the page says
    so when there are more.
  - **Delete** (`deleteTopic`): status `deleted` (migration 0089), hidden from every list. The row stays so discovery,
    which finds topics by fingerprint, never suggests it again. A topic on the calendar takes its item with it through
    `removeFromCalendar` (`lib/editorial/calendar-delete.ts`), the same code as the calendar's Delete (D-203): a post
    the calendar scheduled goes back to draft, drafts are closed, a never-live post goes to the trash, the event leaves
    the connected calendar. **A published topic is never deleted** (409): **Archive** (status `archived`) puts it away
    from the lists with its article live; Unarchive brings it back.
  - **Dates and drafts go through the calendar item's own routes**: Schedule / Change schedule / Unschedule call
    `/api/admin/seo/calendar/{id}/schedule` (POST/DELETE), Regenerate draft calls `/improve` with the comments (D-197),
    Generate draft calls `/draft`. Nothing about scheduling or publishing is duplicated.
  - **Edit** also sets the target keyword (first in `keywords`, the others kept), the category and the angle.
  - **Bulk** `POST /api/admin/editorial/topics/bulk { action, ids }` (at most 100): `validate` (not valid yet, or
    invalid: a rejected invalid topic is restored first), `schedule` (valid and off the calendar), `reject` (undecided),
    `delete` (as Delete; published skipped). Flows are started 20 topics per run (their limit). It answers how many
    were done and skipped.
  - Every action is admin-only (seoRoute) and audited (`editorial.topic.*` from the library, `editorial.topic.*` /
    `editorial.topic.bulk.*` from the routes).
- **Guard tests.** `calendar-delete.ts` now imports `holdScheduledPost` (and only that) from `calendar-schedule.ts`, and
  its importers are the calendar item route and `topic-lifecycle.ts` (tests/seo-intel-cms.test.ts).
- **Not done.** Editing a topic already on the calendar is done on its calendar entry (its brief), as before.
