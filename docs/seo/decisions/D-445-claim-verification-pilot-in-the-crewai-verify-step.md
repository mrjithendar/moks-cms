## D-445 Claim verification pilot in the CrewAI verification step (KAN-238, KAN-188, 2026-12-17)

- **Why.** KAN-235 to KAN-237 built moks-rag's claim verifier (FastAPI contract v1, hybrid retrieval with evidence,
  LangGraph verifier). KAN-238 pilots it on drafts only, behind a default-off switch, with results bound to the exact
  draft revision and visible on the existing review page.
- **What changed.**
  - Web: switch `CLAIM_VERIFICATION_PILOT` (Admin settings → AI & SEO → Claim verification pilot, runtime-settings
    ON_OFF pattern, default off); migration 0143 (`seo_claim_pilot_drafts`, `seo_claim_verifications`);
    `src/lib/editorial/claim-pilot.ts`; the review page's Claim verification panel (Opt in, Verify again, End pilot,
    per-claim verdicts and evidence, stale and failure states); callbacks `GET /editorial/claims/{id}` and
    `POST /editorial/claims/{id}/result`; publication eligibility reason `claim_pilot`.
  - seo-agent: `claim_verification_flow` (started by an editor, never on a schedule); `RagClient.verify_claims` (sent
    once: the verifier spends LiteLLM tokens); draft_topic_flow's verify step checks an opted-in draft written again
    and reports after the save; `app/claim_pilot_eval.py` for the baseline vs pilot report.
- **Choices.** The revision is `sha256:` + SHA-256 of `body_mdx`, computed on both sides. A verifier failure
  (moks-rag 502/503/504, no answer) is stored as `unavailable`, `timeout` or `disabled`, never as
  `insufficient_evidence`. An opted-in draft is held from publishing so a pilot result is always seen before release.
- **Not changed.** Approval, publishing rules for drafts outside the pilot, LiteLLM models and budgets.
- **Tests.** `tests/kan238-claim-pilot.test.ts` (14), `seo-agent/tests/test_claim_verification.py` (35: enabled,
  disabled, timeout, unavailable, stale, verify-step hook, single send, registration, evaluation report),
  `seo-agent/tests/test_contract.py` (client calls hit server routes).
- **Rollback.** Switch off; revert the commit; then `src/db/rollback/0143_claim_verification_pilot.down.sql`
  (drops the opt-ins and results only). See `docs/seo/CLAIM_VERIFICATION_PILOT.md`.
