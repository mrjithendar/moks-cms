## Content topics: Retrain now works again (2026-12-04)

- **Why.** AI & SEO → Content topics → *Retrain now* and *Bootstrap labels with Claude* answered "This legacy news flow
  was removed…" (HTTP 410). #273 deleted `news_train_flow` with the per-story news flows, but the topic classifier it
  trains is still what news ingest's classify step serves (`desk.classify_and_novelty`). With no trained classifier,
  every cluster the keyword rules miss goes to the LLM fallback, and the page offered two buttons that always failed.
- **What changed.** `news_train_flow` is back as a thin flow over the unchanged `desk.train_models` (bootstrap labels
  booked to the run under the news budget, like ingest's fallback). It is manual and schedulable, with no built-in
  schedule (the old weekly row was deleted by migration 0054; add one under Flows → Schedules if wanted). The
  catalogue row comes from the agent's flow list on the next sync, so there is no migration. `train()` in
  `src/lib/news/agent.ts` starts it again. The Content topics description no longer says it retrains weekly.
- **Still 410 (not changed here).** Settings → style review and Profiles & playground (`styleReview`, `playground`,
  `saveAsDraft`): their flows drafted through the removed news desk crew.
- **Files.** `seo-agent/app/flows/{news,__init__}.py`, `seo-agent/app/metrics.py`,
  `seo-agent/tests/test_{news_flows,console,tools_api}.py`, `src/lib/news/agent.ts`, `src/lib/seo-agent/client.ts`,
  `src/lib/crewai/flows.ts`, `src/app/admin/(growth)/content/topics/page.tsx`, `tests/crewai-console-config.test.ts`,
  `docs/news/{ML,ARCHITECTURE}.md`.
