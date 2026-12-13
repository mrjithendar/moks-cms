## Topics: one list of every topic, lifecycle filters, delete, archive and bulk actions (D-213, KAN-63, 2026-12-13)

KAN-63 with its subtasks KAN-78 (data), KAN-79 (list), KAN-80 (delete, reschedule), KAN-81 (regenerate, edit),
KAN-82 (bulk, Add topic), KAN-83 (tests; live check after release), in one pull request.

- **Data:** `src/lib/editorial/topic-lifecycle.ts` (stageOf, TOPIC_FILTERS, readTopics / queryTopics / listTopics,
  deleteTopic, archiveTopic); `discovery.ts` exports `candidateOf` and TopicCandidate gains `keywords` and `category`.
- **Migration 0089** `0089_topic_delete_archive.sql`: topic statuses `deleted` and `archived` (rollback file).
- **Routes:** `/api/admin/editorial/topics/{id}` gains `delete`, `archive`, `unarchive` and `edit` keyword / category /
  angle; new `/api/admin/editorial/topics/bulk`. The calendar item's DELETE route now calls
  `removeFromCalendar` (same behaviour).
- **Page:** `/admin/calendar/topics` rebuilt: filter chips with counts (More for the rest), search, source, category,
  first-seen dates, sort, pages of 50, stage pill per row, row actions that apply now, Details for the evidence, bulk
  bar, Add topic and Discovery runs folded. Components `TopicRowActions.tsx`, `TopicBulkBar.tsx`; `TopicEditor.tsx`
  extended. User guide entry "Topics" rewritten.
- Tests: `tests/editorial-topic-lifecycle.test.ts` (new: stages, filters and old ids, list counts/search/pages, delete
  with the calendar item and post, published refused + archive, edit fields, bulk, migration 0089 and its rollback);
  `tests/seo-intel-cms.test.ts` guard lists updated.
- Live check (KAN-83) after the release: filter counts against the database, one action of each kind on a test topic.
