## Learned changes wait for a person's sign-off (D-368, Phase 14 follow-up, 2026-12-16)

- The query-cluster model and the intent classifier no longer switch themselves on when they beat their rule: they
  wait on ML models for a person's sign-off, like decay. The review covers the method and embedding model.
- ML models opens with "Waiting for your approval": models waiting for review and a pending weights proposal.
- A sign-off names the version reviewed; a newer retrain in between is refused (409).
- The editorial topic model needs at least 50 measured articles, in the agent and in the web app's callback.
- No migration. Rollback: revert.
