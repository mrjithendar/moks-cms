## D-367 The news crew's leftovers are removed: test-only topic queries, cover regenerate, quality gates (Phase 13 follow-up, 2026-12-16)

- **Why.** D-365 removed the News Desk crew and listed what it left for a follow-up: `listTopics`/`queryTopics` in
  `src/lib/editorial/topic-lifecycle.ts`, which only tests called (gap analysis G-DUP-9, row 27); the news review
  page's cover **Regenerate** and **Use template cover**; and the news quality gates, which only the crew's checks read.
- **Topic queries.** `queryTopics` (filter, search, sort, page in memory) and `listTopics` (read, then query) are
  removed with their types `TopicQuery` and `TopicSort`. The Topics list's filters, search, sort and paging are the
  editorial workspace's (`lib/editorial/workspace.ts`); the routes use `readTopics`, `shownTitle`, `deleteTopic` and
  `archiveTopic`, which stay. The tests that used `listTopics` now read `readTopics` and check each row's `stage` and
  `filter`; the assertions on the removed search, source filter and paging went with the code they tested.
- **Cover regenerate.** `POST /api/admin/news/drafts/:id/image` takes only `{ action: "choose", imageId }`, picking
  one of the article's stored covers. `regenerate` and `template` started a media job for the linked post, but since
  D-365 nothing writes that image back to the news draft, so the review page never showed it. `regenerateImage` in
  `lib/news/agent.ts` and the two buttons and prompt field are gone. A request with the old actions gets 400.
- **Quality gates.** The **Quality gates** card (AI & drafts) and the content flow editor's **Quality** section are
  removed, and so are the seo-agent's `desk._quality`, `JobConfig.effective_quality`, `NewsSettings.quality`,
  `calibration.effective_paragraph_cosine` and the calibration table's `paragraph_cosine`. Stored values stay readable:
  the web schemas (`newsSettingsSchema.quality`, a job's `config.quality`, `qualitySchema`) still accept and check them,
  the content flow editor saves a job's stored `quality` back unchanged, `JobConfig.quality` still validates against
  the gates' ranges, and the agent's news settings ignore the field. No row is changed: there is no migration.
- **Kept.** The news metric counters and purposes (history), `news_articles.quality` (what earlier runs recorded) and
  the run views that show it.
- **Not in this change.** `reindex_flow`'s `full`/`force` inputs (the RAG paths, Phase 13 row 26) and the redirect-only
  `/admin/calendar/*` pages (row 12). The `writer_model` and `vision_model` fields of the `news` row also lost their
  reader with the crew; they are left for a later change.
- **Tests.** `tests/crew-jobs-admin.test.ts` (no quality group; a row saved with gates still parses and keeps them),
  `tests/editorial-topic-lifecycle.test.ts`, `editorial-calendar-topics`, `editorial-calendar-gaps`, `editorial-trash`,
  `source-labels`; seo-agent `tests/test_content_jobs.py` (a stored job and news row with gates still load) and
  `tests/test_embeddings_model.py`.
- **Rollback.** Revert the pull request. No data changed.
