## D-190 Flow inventory: no flow is unused; new_article_flow stays; dead code of removed flows deleted (2026-12-13)

- **Asked.** The owner's plan ("redesign and delete unused flows"): the editorial chain is `find_content_topics_flow` →
  `validate_calendar_topic_flow` → `schedule_topic_flow` → `content_research_agent_flow` → `draft_topic_flow` →
  `add_images_to_draft_flow` (→ quality → `publish_flow`); delete what nothing uses.
- **Inventory.** Every flow in `SPECS` was checked against the code: schedules seeded by migrations (0037, 0075, 0082),
  workflow event triggers (`app/workflows/catalogue.py`), web call sites of `kickoff` (admin buttons, the web scheduler
  and queue worker, the calendar), the admin MCP server. The production database was not read, so schedules an admin
  made in the console are unknown. The table, one row per flow or family, is in [FLOWS.md](../FLOWS.md#flow-inventory-d-190-2026-12-13).

  | Flow | Used by | Decision |
  |---|---|---|
  | find_content_topics_flow, validate_calendar_topic_flow, schedule_topic_flow | schedule + event chain + Topics buttons | kept |
  | content_research_agent_flow, draft_topic_flow, add_images_to_draft_flow | every calendar draft while researchFlows is on; event chain | kept |
  | new_article_flow | Improve (always); review-queue Regenerate of a new-article draft (`services/review.py`); calendar drafts while researchFlows is off; MCP `kickoff_flow`; the Editorial crew's test runs replay it | **kept** (see below) |
  | visual_auditor_flow, editorial_quality_flow | quality check runs | kept |
  | publish_flow | approval, publication tick | kept |
  | optimize_article_flow, weekly_recommendations_flow, internal_linking_flow, report_flow | schedules (0037), buttons, MCP | kept |
  | gsc_sync_flow, ga4_sync_flow, tech_audit_flow + 11 D-170 job flows | web SEO scheduler, buttons, MCP | kept |
  | 7 D-171 queue flows | web queue worker | kept |
  | reindex_flow, ask_gaps_flow, seo_ml_flow | schedules (0037); Reindex / Run now | kept |
  | seo_intel_sync_flow | no code starter: an admin's schedule or Run (README: schedule after seo_ml_flow); its documents ground drafting | kept (check prod schedule) |
  | rag_reindex_flow, x_topic_spikes_flow, backup_flow | settings buttons, daily tick, crewconfig schedule | kept |
  | image_generation_flow, video_generation_flow | media generation jobs | kept |
  | promotion_flow, content_ideas_flow | schedules (0037), Promotion buttons | kept |
  | editorial_feedback_flow, seo_strategist_flow, content_performance_audit_flow | Run now / Workflows board | kept |
  | news_job_flow, news_ingest_flow, news_train_flow | content flow dispatch, Run/Retry, Test, Retrain; MCP news tools | kept |
  | crew_test_flow, skill_test_flow, custom_flow | console test pages, custom flows | kept |

- **No flow removed, so no migration.** Number 0087 was not taken. Nothing changes for a run, a schedule or a button.
- **new_article_flow stays.** *Superseded by [D-197](D-197-new-article-flow-retired-research-first-is-the-only-drafting-path.md)
  (KAN-28): the four proposed steps below are built and `new_article_flow` is removed.* Calendar drafting already goes research-first (researchFlows on), but four live paths
  still start `new_article_flow`: Improve (`orchestrate.ts` `improveCalendarDraft`, trigger `improve`), the review
  queue's Regenerate of a new-article draft (also one written by `draft_topic_flow`), the admin MCP `kickoff_flow`
  allowlist, and the researchFlows=false fallback. Removing it would break the first two. **Proposed** (not built):
  (1) give `content_research_agent_flow` / `draft_topic_flow` a `feedback` input and the current draft, and route
  Improve and Regenerate through them; (2) swap `new_article_flow` for `content_research_agent_flow` in
  `MCP_KICKOFF_ALLOWLIST` and the MCP `KickoffName`; (3) make research-first the only path (drop the setting); then
  (4) remove `new_article_flow`, the Editorial crew, `NewArticleInput` and the run-page handling, with old runs kept as
  `BACKGROUND_FLOWS`-style history.
- **Dead code removed** (paths of flows removed earlier, nothing calls them):
  - agent `app/news/desk.py` `style_review` + `edit_distance_ratio` and the stores' `edited_articles` (the body of
    `news_style_review_flow`, removed in 0054; the web route already answers 410);
  - `src/lib/crewai/flows.ts` rerun kinds `cron` (`news_dispatch_flow`) and `news` (per-story news runs): no flow had
    them; such runs fall back to "no", like any unknown flow;
  - `app/news/dispatch.py` no longer says `news_dispatch_flow` does the housekeeping.
- **Kept on purpose.** `BACKGROUND_FLOWS = ["news_dispatch_flow"]` (D-184, old runs out of the totals), the runlog
  word for `style_review` (old run logs), the 410 stubs in `lib/news/agent.ts`, the tests that check the removed names
  stay removed, and the catalogue fixture.
- **Found, not changed.** (a) Since `news_dispatch_flow` went (0054), nothing calls the news store's `prune` (news run
  logs and items are no longer pruned by age); `retention_flow` does not cover the news tables. (b) The agent's
  `draft_story` / `make_cover` chain in `app/news/desk.py` (the body of `news_draft_flow`) is only reached by tests and
  the News crew's test replay. (c) The Content profiles page still shows the style-review button, whose route answers
  410. Each needs an owner decision. (a) and (c) were done in D-194.
