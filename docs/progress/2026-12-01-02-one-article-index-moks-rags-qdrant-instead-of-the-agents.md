## One article index: moks-rag's Qdrant instead of the agent's pgvector table (2026-12-01, owner request, D-119)

- **What changed.** Ask the Blog, the public MCP search, the crews' search tool, the news desk's site check, related
  articles and internal linking now read moks-rag's `cms_content` through `seo-agent/app/rag_index.py`
  (`MoksRagIndex`). The agent's pgvector index is no longer created, written or searched: `PgVectorIndex`, the chunk
  browser and `GET /chunks*` are removed. `/admin/article-index` shows the collection and the sync jobs. The site
  report's RAG page counts article index syncs. Ask the Blog's default floor is bge-m3's (0.52).
- **Files.** Agent: `app/rag_index.py` (new), `app/index.py`, `app/main.py`, `app/moks_rag.py` (`dense_score`,
  `min_dense_score`, `list_documents`), `app/config.py`, `app/rag_eval.py` (its scratch-table DDL moved in),
  `app/metrics.py`, `app/flows/maintenance.py`, `app/flows/publish.py`, `app/admin_settings/groups/retrieval.py`;
  `app/chunk_browser.py` removed; `tests/test_rag_index.py` (new), `tests/test_chunk_browser.py` removed, pgvector
  index tests removed from `test_postgres.py`, `test_review_llm_rag.py`, `test_execution.py`,
  `test_ask_and_chunks.py`. Web app: `src/app/admin/article-index/page.tsx`, `src/lib/seo-agent/client.ts`,
  `src/lib/reports/collect.ts`, `src/lib/reports/catalog.ts`, `src/lib/user-guide.ts`,
  `tests/seo-agent-chunks.test.ts`. Docs: `docs/seo/RAG.md` "The article index (D-119)", `docs/RAG.md`, D-119,
  `docs/seo/FLOWS.md`, `docs/seo/SECURITY.md`, `docs/settings/seo-agent.md`, the two READMEs.
- **Verified in the cloud session that wrote it** (2026-12-01): agent `ruff check` clean, `mypy app` clean, `pytest`
  802 passed, 21 skipped (the Postgres tests: no PostgreSQL 18 with pgvector there, **not run**; CI runs them); web
  `eslint .` 0 errors (master's 6 warnings), `npm run typecheck` passes, `vitest run` 152 files, 1,669 passed, 1
  skipped. `npm run build` **not completed**: the session could not fetch Google Fonts. **Not tried against a live
  rag-api or the cluster**: no retrieval quality was measured.
- **Manual steps, in this order.**
  1. The agent's deployment needs `RAG_API_URL` and `RAG_BEARER_TOKEN` (Secret `seo-agent-rag`, moks-rag
     `scripts/issue-service-token.sh moks-seo-agent`), and the web app's Hybrid RAG token must be set, or Ask the
     Blog answers only with its fallback.
  2. `cms_content` must hold the posts: Settings → Integrations → Hybrid RAG → Reindex all posts, then check
     `/admin/article-index`.
  3. Measure before readers do: moks-rag's `rag-eval` CronJob and `seo_ml_flow`'s `rag_eval` step, compared with the
     pgvector numbers in docs/seo/RAG.md.
  4. Clear or lower a "Lowest similarity" saved under Settings → Retrieval for bge-small (0.66).
  5. Later, when a rollback is no longer wanted: drop `seo_article_chunks` (docs/seo/RAG.md "Removing the old table").
- **Open.** D-119 "Open": the interim floor, the news desk's and internal linking's cutoffs on bge-m3, `RAG_MODE` and
  two metrics that no longer do anything, anchors of repeated headings, an edited post's cached answers (15 minutes),
  single replicas of rag-api and LiteLLM.
