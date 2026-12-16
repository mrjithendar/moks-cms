## D-368 Learned changes wait for a person's sign-off (Phase 14 follow-up, 2026-12-16)

- **Why.** Phase 14 asks that learning never reinforce low-quality content: it needs enough samples, and a person
  approves any change to the strategy. The Phase 15 review of Phases 08 to 14 listed "human approval of strategy
  changes" as not met.
- **What was already in place.** Learned recommendation weights are only proposed (50 outcomes minimum, a positive
  confidence interval) and change nothing until approved on Settings (`seo_ml_weight_proposals`). The decay
  model needs a review of its real back-test. The related-articles model never activates on its own. The editorial
  topic model is shown under Topic ranking and never ranks topics.
- **Root cause of the gap.** `register()` in `seo-agent/app/seo_ml/train.py` activates a model as soon as it beats
  its rule unless the caller asks for a review, and only decay asked. The query-cluster model and the intent
  classifier switched themselves on, changing the clusters and intents every keyword view, content-gap list and
  recommendation reads. The topic model needed only folds with both outcomes, so it could pass on a few dozen
  articles, and the web app accepted any sample size.
- **What changed.**
  1. Query clusters and intent register with `needs_review`. A version that beats the rule waits ("needs review") and
     the site keeps the rule until a person signs it off. The review covers the method and embedding model (clusters)
     or the Haiku prompt version and embedding model (intent); a retrain with the same key that still wins keeps it.
  2. The Models page (existing admin, no new navigation) opens with **Waiting for your approval**: every model that
     beat its rule and waits for review, and a pending weights proposal with its outcome count. Each waiting model
     has **Reviewed: use the model** (before, only decay had it).
  3. A sign-off names the version the person looked at. If a retrain has replaced it meanwhile, the API answers 409
     and nothing changes.
  4. The topic model learns from at least 50 measured articles (`MIN_OUTCOMES`); `feedbackModelCallback` refuses a
     passing model with fewer (`MIN_TOPIC_OUTCOMES`).
- **Effect.** A cluster or intent model in use today stays in use until its next weekly retrain. From then on it waits
  for your sign-off on ML models, and the site uses the rules meanwhile. No data is deleted.
- **No migration.** Rollback: revert the commit. Signed-off versions keep their `reviewed_by`.
- **Tests.** `seo-agent/tests/test_seo_ml.py` (clusters and intent wait for a sign-off; a new embedding model needs a
  new one; the flow leaves both inactive), `seo-agent/tests/test_editorial_feedback.py` (no model below 50 articles),
  `tests/seo-v5-ml.test.ts` (a sign-off for a replaced version is refused, the current one activates),
  `tests/editorial-feedback.test.ts` (a passing model under 50 articles is refused).
