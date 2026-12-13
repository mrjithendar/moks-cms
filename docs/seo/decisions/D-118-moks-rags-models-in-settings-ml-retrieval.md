## D-118 moks-rag's models in Settings → ML & retrieval (owner request 2026-12-01)

- **What.** The owner's ML plan for moks-rag (mrjithendar/moks-rag, phase 5): "In moks-cms, add a moks-rag card to AI &
  SEO settings -> ML & retrieval, reusing MlSettingsCard." The **moks-rag models** card sits under the SEO models'
  card: each moks-rag model kind per collection, what it uses and why, its override, the latest training runs and Run
  training now.
- **Reuse.** MlSettingsCard reads the SEO tables itself and is about SEO, so the parts both need were shared instead:
  `MlModelRows` (the list of models, now used by both cards) and `ModelOverride`, which takes an `endpoint` and a
  `collection` (moks-rag has a model per collection; the SEO models' calls are unchanged).
- **rag-api decides.** moks-cms stores nothing about these models: the card reads rag-api live, and the two routes
  (`/api/admin/rag/models/{kind}`, `/api/admin/rag/models/run`) pass the change to rag-api with the Hybrid RAG token,
  whose access rule needs `"ml"` (moks-rag PR). They are `seoRoute`s (admin, same origin, rate limits) with a new
  `auditPrefix` option, so the audit log says `rag.ml.override` / `rag.ml.run`.
- **Run now never starts a Job from the site.** rag-api records the request and its own CronJob runs it (moks-rag
  docs/ML.md "Run now").
- **Open.** The card is in the ML & retrieval section, listed only while the SEO agent is set up; a site using Hybrid
  RAG without the agent does not see it.
