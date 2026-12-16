## Phase 13 follow-up: one full rebuild of the article index (2026-12-16)

D-363. Phase 01 backlog row 26 (G-DUP-1). No migration.

- Five ways into moks-rag's `cms_content` become two: the web app's change queue (every committed post change,
  publishing included) and one full rebuild that `rag_reindex_flow` and `reindex_flow` both run.
- `seo-agent/app/flows/rag_reindex.py`: `FullRebuild` and both flows; `reindex_flow` moved here from
  `app/flows/maintenance.py`, keeps its inputs, and `article_ids` now limits the run.
- `seo-agent/app/flows/publish.py`: the `reindex` step is removed (the publish already queued the sync).
- `seo-agent/app/rag_index.py`, `app/main.py`, `app/flows/base.py`: the agent's own "queue every post" path removed;
  `changed()` drops cached Ask the Blog answers after a rebuild that changed the collection.
- `src/lib/rag/sync.ts`: the plan carries `postId`; header comment lists the two paths.
- Docs: `docs/RAG.md`, `docs/seo/RAG.md`, `docs/seo/FLOWS.md`, user guide, Phase 01 reconciliation, tracker.
- Tests: `seo-agent/tests/test_rag_reindex.py` (reindex_flow runs the same rebuild, the named articles only, an older
  web app, cached answers dropped or kept, no reindex step in publish_flow), `test_rag_index.py`, `test_flows.py`,
  `tests/rag.test.ts` (post ids in the plan).
- Rollback: revert.
