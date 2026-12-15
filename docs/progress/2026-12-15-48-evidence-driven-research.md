## Evidence-driven content research, Phase 07 (D-347, 2026-12-15)

A research brief's claim is now verified only when the text of a source the researcher actually retrieved supports it;
a URL alone, or a quote the page does not contain, leaves it unverified with the reason. Sources are ranked by the
Phase 07 priority and carry their version, retrieval time and staleness; the brief's evidence records are stored.
Details and rollback: [D-347](../seo/decisions/D-347-evidence-driven-research.md).

- `seo-agent/app/research_evidence.py` (new): retrieval ledger, deterministic support check, source tiers, versions,
  staleness, duplicate evidence.
- `seo-agent/app/tools/__init__.py`: the researcher's tools record the text they return.
- `seo-agent/app/flows/content_research.py`, `gap_research.py`, `draft_topic.py`: assess claims, store the structured
  brief, add only supported gap facts.
- `seo-agent/app/agents/schemas.py`, `catalogue.py`: verbatim quotes per source and research questions (`agents-v5`).
- `seo-agent/app/site_context.py`: moks-rag passages that are not published are never evidence.
- `src/lib/editorial/research-briefs.ts`: claim support and source fields, `details`; an assessed claim is verified
  only when supported; the history leaves out the evidence records.
- `src/lib/seo-intel/handoff.ts`: a draft's linked sources are kept when the post already lists sources.
- Migration `0100_research_evidence.sql` (adds `seo_editorial_research.details`, jsonb, default `{}`), rollback
  `src/db/rollback/0100_research_evidence.down.sql`, test `tests/migration-0100.test.ts`.
- Tests: `seo-agent/tests/test_research_evidence.py` (Kubernetes, AWS, Terraform, Python and AI cases),
  `seo-agent/tests/test_research_drafting.py`, `tests/editorial-research-drafting.test.ts`.
- Docs: `docs/seo/EDITORIAL_AUTOMATION.md`, `docs/seo/RAG.md`, user guide (Research checks), Research checks card help,
  `docs/engineering/implementation-progress.md` (Phase 07) and `phase-01-reconciliation.md` (G-QC-6).
- moks-rag (separate PR, mrjithendar/moks-rag#49): evaluation adds precision@K, nDCG@K, citation support@K, no-answer
  accuracy, duplicate evidence rate and reranking deltas, with a draft technical fixture.

No menu or setting change. No retrieval metric was measured against production in this change.
