## D-46 No Message Batches inside graphs
`weekly_recommendations` fans out to `optimize_article` children. Each child needs its model answer inline
(validate → one retry → human_review), and a batch result can take up to 24 hours. Children therefore use the
synchronous API with prompt caching, with concurrency capped at 2. The legacy path keeps Batches (−50 %); the
difference is about $1 a month at the current size (COSTS.md).
