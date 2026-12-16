## D-365 The unused News Desk crew is removed (Phase 13 follow-up, 2026-12-16)

- **Why.** The Phase 01 gap analysis found that the News Desk crew had no live caller (G-DUP-5): `draft_story` lost its
  only caller when `news_draft_flow` was removed (D-190, D-194), but the crew, its six tools, its quality gates, its
  cover-image path and four callback routes that only the crew used stayed behind. Six admin skills still targeted its
  agents (G-DUP-6). Row 27 of the gap analysis asked for their removal.
- **What was removed (moks-seo-agent).** `app/news/crew.py`, `app/news/tools.py` (the six tools `read_news_item`,
  `fetch_allowlisted`, `vector_search_site`, `fact_sheet`, `writing_profile`, `image_profile`), `app/news/quality.py`,
  `app/news/images.py`; from `app/news/desk.py` the drafting, cover and vision code (`draft_story`, `make_cover`,
  `vision` and their helpers); the crew's draft, fact sheet, fact check and image schemas (only `TopicLabels` stays,
  for the topic labeller); the crew from `CREW_IDS`, `CREW_CATEGORIES`, the crew test run and the tool allowlist; the
  `news_tags` skill tags; the web app client methods `news_save_draft`, `news_store_media`, `news_generate_image`
  and `news_update_draft_image`. News ingest, clustering, topic labels, the job and train flows are unchanged.
- **What was removed (web app).** The callback routes `POST /news/drafts`, `/news/drafts/:id/image`, `/news/media`
  and `/news/images/generate`, and the functions behind the last three. `newsSaveDraft` stays as a library function
  for the news review page's local demo seed (`scripts/news-e2e-seed.ts`) and its tests. The six news default skills
  (`news-sourcing`, `news-analysis`, `security-advisory`, `release-coverage`, `news-digest`, `cover-image-brief`) and
  the news run tags on the Skills page's help are gone.
- **Kept, like the Editorial crew in D-197.** The crew key `news` is in `RETIRED_CREW_IDS` and its six agents in
  `RETIRED_AGENTS` and the web app's `CREW_AGENTS`, so a stored skill, crew version or metric row that names them
  stays valid. The tag pattern still accepts `topic:`, `mode:`, `cve` and `release`, so stored skills keep saving.
  Metric purposes `news.crew` and `news.vision` stay for the usage history. No table, column or row is changed: there
  is no migration.
- **Stored default skills.** A site that ran an earlier version has the six news defaults as `builtin` rows. They are
  no longer re-added on deploy. The Skills page shows each as "Retired default" with a Delete button: a default the
  site no longer ships can be deleted, because it would not come back (`deleteSkill`). Shipped defaults still cannot
  be deleted (disable them instead). Nothing deletes them automatically.
- **Not in this change.** reindex_flow's `full` and `force` inputs (the Phase 13 RAG consolidation, row 26),
  `listTopics`/`queryTopics` in `topic-lifecycle.ts`, the admin's news cover regenerate path and the news quality
  settings, which no longer drive any gate.
- **Tests.** `tests/news-desk.test.ts` (the four routes answer 404), `tests/agent-skills.test.ts` (a retired default is
  marked, not re-added and deletable; a shipped one is not), `tests/crewai-config-bundle.test.ts` (on the
  optimization crew), seo-agent `tests/test_skills.py`, `tests/test_config_catalogue.py`, `tests/test_console.py`,
  `tests/test_structured_schemas.py` and the news flow tests.
- **Rollback.** Revert the pull request. No data changed, so nothing needs restoring; the six default skills would be
  added again on the next deploy where they were deleted.
