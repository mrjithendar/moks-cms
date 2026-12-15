## D-347 Evidence-driven content research: a claim is verified only by text the research retrieved (Phase 07, 2026-12-15)

**Asked.** Phase 07 of the owner's editorial programme: generate content grounded in retrieved, inspectable evidence. A
known URL alone must not count as verified evidence; the retrieved content must support the claim; citations survive
rewriting, editing, validation and publishing; stale documentation and version mismatches are detected; sources are
ranked (official documentation, official release notes, original research, recognised technical publications, approved
internal knowledge, this site's articles, other); generated content is not indexed as trusted evidence without
editorial review; MOKS-RAG evaluation reports recall@K, citation support, relevance, no-answer accuracy, reranking
effect, latency and duplicate evidence. No new vector database.

**Before.** content_research_agent_flow (D-179) stored a brief whose claim was `verified` as soon as it named a source
the agent had been given or had listed (D-179's rule). Nothing compared the claim with what the page said, so a URL the
model knew, or a quote the page does not contain, counted as evidence. Sources had no tier, version or retrieval time.

**Decided.**

- **Retrieval ledger.** While the Editorial Researcher runs, every tool that returns a source's text records it
  (`seo-agent/app/research_evidence.py`, `RETRIEVAL_SINK`, filled by `ToolContext`): documentation pages read with
  `fetch_allowlisted_docs` (also when Docling converted them), this site's articles (`read_article`), registry answers
  (`release_versions`) and the moks-rag passages the flow gathered. Search results and URLs the agent was only given are
  leads, not evidence.
- **Deterministic support check.** After the run, each fact is checked against the retrieved text of every source it
  cites: `supported` (its quoted excerpt is in the page, normalised, and shares the claim's words; or a passage carries
  the claim's words and every number and version it states, with no negation flipping it), `partial`, `unsupported`,
  `not_retrieved` (a URL alone) or `no_source`. Only `supported` is verified. No model call decides what counts as
  evidence. The researcher is asked for verbatim quotes per source (`ResearchFact.quotes`) and for its research questions
  (prompt version `agents-v5`).
- **Structured brief.** Each claim keeps `support`, `citedSourceIds` (what the research cited) and `evidenceIds`; a
  verified claim's `sourceIds` are the sources that support it. Each source carries `tier`/`tierRank`, the `version` its
  URL documents, `retrieved`, `stale` and `accessedAt`, and sources are listed by priority. A new `details` column on
  `seo_editorial_research` (migration 0100, jsonb, default `{}`) holds the audience, research questions, the source
  priority, the evidence records `e1…` (claim, source, retrieved excerpt, version, retrieval time, duplicate-of), an
  evidence summary and freshness warnings (stale sources: older than 24 months, 6 for news; version mismatches between a
  claim and the page's version; mixed versions of one product). Capped at 200 records and 400,000 characters.
- **Web side.** `attribute()` (src/lib/editorial/research-briefs.ts) never marks an assessed claim verified unless its
  support is `supported`, whatever the caller sends; older callers without `support` keep the D-179 rule. The source
  minimum (D-152) therefore counts only sites whose text supports a claim. A brief with cited but unsupported claims only
  is `insufficient` with that reason.
- **Citations kept through drafting.** Gap research (`gap_research.py`) adds only supported facts to the brief;
  draft_topic_flow's gap check uses the same ledger. When a post already has sources, the hand-off
  (`topicDraftPatch`) adds the draft's sources the new body links to and the post does not list, instead of dropping
  them.
- **Generated content is not trusted evidence.** Only published posts are synced to moks-rag (`lib/rag/sync.ts`), and
  publishing needs a person's approval (auto-link drafts only add links). The seo-agent now also skips any moks-rag
  chunk whose metadata says it is not `published` (`site_context.site_articles`), so a draft indexed by mistake is never
  cited.
- **Isolation.** Unchanged: each site reads its own moks-rag collection; the RagClient refuses writes outside it.
- **MOKS-RAG evaluation** (moks-rag `rag_api/eval.py`): precision@K, nDCG@K, citation support@K (a question's `evidence`
  quote found in a retrieved chunk), no-answer accuracy and false-abstention rate at a threshold, duplicate evidence rate,
  and reranking deltas, beside the existing recall@K, MRR and latency. A draft fixture covers Kubernetes, AWS, Terraform,
  Python and AI questions plus no-answer questions; its numbers are only meaningful against a real collection.

**Not done.** No UI change (the brief's details are stored and returned by the research API; showing them is a later
phase). No retrieval metric was measured against production: the evaluation tests use a fake transport.

**Rollback.** Revert the commit; `src/db/rollback/0100_research_evidence.down.sql` drops the `details` column. Briefs
written meanwhile keep their extra claim and source keys in jsonb, which older code ignores.
