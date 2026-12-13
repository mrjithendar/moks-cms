## D-50 The orchestrator stays `legacy` until switched
`SEO_ORCHESTRATOR` defaults to `legacy`. That makes rollback a config change, and merging this branch changes nothing
until the agent, its Secret and pgvector are in place. Drafts remember their owner (`thread_id`), so switching modes
never strands one.
