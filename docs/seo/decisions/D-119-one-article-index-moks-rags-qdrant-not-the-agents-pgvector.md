## D-119 One article index: moks-rag's Qdrant, not the agent's pgvector table (owner request 2026-12-01)

- **Why.** Every published post was chunked, embedded and stored twice: in the agent's `seo_article_chunks`
  (pgvector, bge-small by default), which Ask the Blog, the MCP search and related articles read, and in moks-rag's
  `cms_content` (Qdrant, bge-m3 + BM25), which only the new-article flow's grounding and Open WebUI read. Two chunkers,
  two evaluations, and moks-rag's four models tuned a search no reader used. The owner: "remove pgvector index and
  route to qdrant for all."
- **What.** `app/rag_index.py` `MoksRagIndex` implements the existing `Retriever` on the moks-rag client and is the
  only article index. `PgVectorIndex`, its DDL and build-then-swap, the chunk browser (`app/chunk_browser.py`,
  `GET /chunks*`) and their tests are removed. `/admin/article-index` shows the collection and the sync jobs instead
  of rows. The site report counts article index syncs instead of rows of the old table.
- **Nothing in moks-rag changes.** rag-api 0.2.0 already returns `dense_score` and `heading_path`, lists doc_ids and
  takes `min_dense_score`. Three things it does not offer are approximated here, and each is a candidate for a small
  rag-api endpoint later: a passage's anchor (derived from its innermost heading), article-to-article similarity (the
  article's outline as the query), and a version that changes when a stored post's text changes (doc_ids only).
- **The web app writes, the agent reads.** Unchanged from D-104/D-107: the agent's client still refuses to write
  `cms_content`. The agent's reindex asks the web app to queue sync jobs.
- **Not dropped.** `seo_article_chunks` is left in place, unused, so the previous image can be rolled back to. A person
  drops it later (docs/seo/RAG.md "Removing the old table"). AGENTS.md A6: deletion is the owner's step.
- **Kept on purpose.** The agent's embeddings providers, chunker and fusion code: the news desk and SEO-side ML embed
  their own data, and the offline evaluation harness measures the local chunker. Whether that harness is still worth
  keeping now that production does not use its chunker is a separate decision.
- **Open.**
  - `BGE_M3.ask_min_score` (0.52) is interim; calibrate it on moks-rag's eval report. A floor saved in the admin for
    bge-small must be cleared.
  - Recall on the 95-question set through moks-rag was not measured for this change (no access to the cluster). Run
    moks-rag's `rag-eval` and `seo_ml_flow`'s `rag_eval` before switching Ask the Blog's traffic, and compare with the
    pgvector numbers in docs/seo/RAG.md.
  - The news desk's fixed 0.86 "update candidate" cosine and `internal_linking_flow`'s similarity weight were set on
    bge-small and on mean-vector similarity; on bge-m3 and outline queries they select fewer articles until recalibrated.
  - `RAG_MODE` no longer chooses anything (rag-api always fuses dense and sparse); `seo_rag_chunk_tokens` and
    `seo_rag_chunks_truncated_total` are no longer observed. Remove the setting, the metrics and the
    `SeoRagChunksTruncated` alert in a follow-up.
  - rag-api and LiteLLM run one replica each: Ask the Blog now depends on both.
