## D-103 LanceDB removed; the article index is browsed in pgvector (owner decision 2026-11-26)

Replaces D-91, D-92 and D-93; D-47's override is back.

- **Why.** LanceDB only ever held D-93's copy of `seo_article_chunks` on R2, and nothing searched it: Ask the Blog and
  the crews search pgvector, CrewAI memory (D-91 step 1) was never built, and the LanceDB retriever (step 3, second
  half) never came. Measured on 2026-11-24: a query on the R2 copy took about 730 ms against 3.5 ms in pgvector, and
  the copy drifted (a deleted article's chunks stayed). The owner asked for it to be removed completely.
- **Removed.** In the agent: `app/lance_index.py` (the copy), `app/lance_admin.py` and `/lancedb*` (the browser), the
  `LANCEDB_ARTICLE_INDEX` setting, and the dependency (`override-dependencies` drops lancedb, pyarrow and
  lance-namespace, about 105 MiB of image). In the web app: `/admin/lancedb` (now a redirect), its client calls and
  `GET /internal/seo-agent/storage/lancedb`, which handed the agent the media bucket's keys. The agent no longer gets
  any storage keys from the web app.
- **Added: Article index (AI & SEO → Models & data, `/admin/article-index`).** A read-only view of pgvector through the
  agent's `GET /chunks…` routes (moks-seo-agent `app/chunk_browser.py`), because the agent owns the tables and their
  vector size follows the model: counts, model, vector column, index method, size; articles with chunk counts and
  status; one article's chunks; a text search over chunks; one chunk in full with its nearest chunks. During a
  rebuild after an embeddings model change it shows the new table beside the live one and how far the rebuild has got.
- **Read-only on purpose.** D-92 allowed one-row edits because LanceDB was a copy. In pgvector a chunk edited by hand
  would no longer match its vector, and the next reindex rewrites it anyway: change the article instead.
- **Left to the owner.** The files under `jithendar/seo-agent/lancedb/` in the media bucket: nothing reads or writes
  them any more; delete them in the Cloudflare dashboard.
