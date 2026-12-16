## News stories go through topic validation, ranking and the per-run cap (Phase 05, D-353, 2026-12-16)

The owner chose "Same path" for news (Phase 01 finding G-QC-1). A story a content flow picks is now stored as a topic
through discovery's intake and validated; `schedule_topic_flow` then ranks it with every other valid topic under the
per-run cap, dates it and starts its draft. It is no longer put on the calendar and drafted by itself.

- `src/lib/editorial/news-topics.ts` (new): `addNewsTopic` and the pure `newsCandidate`.
- `src/lib/news/callbacks.ts` `newsScheduleToCalendar`: same route and request; stores the topic and starts
  validation; answers with the topic and an outcome.
- `seo-agent/app/flows/news.py`: records `validating`; an older web app's answer still read.
- User guide: the Content flows entry says where a story goes now.
- Tests: `tests/news-topics.test.ts` (8 cases: stored and validated, idempotent, joins discovery's topic for the same
  cluster, an entry from the old path reported as that entry, a repeat kept as invalid without a model, article versus
  news, validation that cannot start, an unknown category); `tests/unified-news-calendar.test.ts` (story → topic →
  validation → ranking commit → calendar entry, news collection, research started);
  `tests/editorial-automation.test.ts` (two cases updated: nothing dated or drafted here);
  `seo-agent/tests/test_news_flows.py` (the run records `validating`).
- No migration. Scheduling (Phase 06) untouched; follow-ups in D-353.
