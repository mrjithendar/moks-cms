## Topics that ask the same as an existing article are found before writing (D-385, KAN-160, 2026-12-16)

- Validation now compares what a topic asks a search engine (intent, products, versions, terms, plus moks-rag and
  Search Console evidence) with the published articles, older open topics and calendar entries. "Karpenter on EKS" no
  longer slips past "EKS autoscaling": it is routed to Content audit to update that article. A repeat of an open topic
  or calendar entry is merged into it. A person's own topic keeps its verdict and shows the overlap.
- Discovery records the same overlap as `already_covered` / `same_search_intent` in the run's decisions.
- Calendar → Topics shows why; metric `moks_editorial_topic_intent_overlap_total{outcome}`.
- No migration. Rollback: revert the PR.
