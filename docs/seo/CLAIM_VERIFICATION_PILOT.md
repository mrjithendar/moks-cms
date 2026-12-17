# Claim verification pilot (KAN-238, D-445)

A draft-only pilot of moks-rag's claim verifier (KAN-235 contract, KAN-236 retrieval and evidence, KAN-237 LangGraph
verifier) inside the existing CrewAI verification step. Off by default. Nothing in it edits, approves or publishes a
draft.

## How it works

1. **Switch.** Admin settings → AI & SEO → Claim verification pilot (`CLAIM_VERIFICATION_PILOT`, under ML & retrieval).
   Default off. moks-rag has its own switch, `CLAIM_VERIFICATION_ENABLED` in `deploy/k8s/rag-api/rag-api.yaml`
   (default `"false"`); both must be on for a verdict.
2. **Opt in.** On a Calendar article's review page (`/admin/review/{draft}`), the Claim verification panel's **Opt in**
   (`POST /api/admin/seo/drafts/{id}/claim-verification`) records the draft in `seo_claim_pilot_drafts` and starts
   `claim_verification_flow`. **Verify again** starts it again; **End pilot** (`DELETE`) takes the draft out, even when
   the switch is off.
3. **Verify.** The seo-agent flow asks the web app for the draft's text (`GET /internal/seo-agent/editorial/claims/{id}`,
   answered only while the switch is on and the draft is opted in), sends it once to moks-rag
   `POST /internal/v1/claims/verify`, and stores the answer (`POST …/claims/{id}/result`) in `seo_claim_verifications`.
   draft_topic_flow's verify step does the same when an opted-in draft is written again (Improve, Regenerate) and
   reports once the new draft is saved.
4. **Revision.** Every result is bound to `sha256:` + the SHA-256 of the draft's `body_mdx`. If the draft changed after
   it was checked, the panel shows the result as **stale**.
5. **Failures are not evidence gaps.** A verifier that is off, slow or failing is stored as `disabled`, `timeout`,
   `unavailable` or `error`, with no verdicts; only `complete` and `partial` (the time budget ended early) carry
   verdicts (`supported`, `contradicted`, `insufficient_evidence`) and their cited passages.
6. **Approval and publishing.** A draft in the pilot is not published while its row exists (publication eligibility
   reason `claim_pilot`); approval is unchanged and stays a person's step on the review page.

## Enablement (needs the owner's yes)

1. moks-rag: set `CLAIM_VERIFICATION_ENABLED: "true"` in `deploy/k8s/rag-api/rag-api.yaml` (merge; ArgoCD syncs).
   The verifier spends LiteLLM tokens through the existing gateway, capped per request by `max_claims` (25) and the
   60 s deadline the seo-agent sends.
2. moks-cms: Admin settings → AI & SEO → Claim verification pilot → **On**.
3. Opt in 10 or more drafts from their review pages.

## Rollback

- Switch the pilot off in Admin settings: no new verification starts and no new result is stored. Opted-in drafts stay
  held from publishing until **End pilot**, so release them first (or keep them held on purpose).
- Switch the verifier off in moks-rag (`CLAIM_VERIFICATION_ENABLED: "false"`): the route answers 503 and results are
  stored as `disabled`.
- Code rollback: revert the KAN-238 commit. The tables are only read by that code.
- Schema rollback (manual, after the code rollback): `src/db/rollback/0143_claim_verification_pilot.down.sql`. It drops
  the opt-ins and every stored result; no draft, post or calendar item is touched.

## Evaluation (baseline vs pilot on the same reviewed sample)

- **Sample.** The drafts opted in during the pilot. For each, an editor labels every claim (`supported`,
  `contradicted`, `unsupported`) and records what the baseline said and what the pilot said, in the JSON format
  documented in `seo-agent/app/claim_pilot_eval.py`.
- **Baseline.** What the editor had before the pilot: draft_topic_flow's verify step (Lab, link and provenance checks,
  and the research brief's cited sources).
- **Measures.** Citation support (supported claims backed by a citation the editor accepts), missed contradictions,
  latency p50/p95 per draft, LiteLLM cost, drafts without an answer, sample size and limitations.
- **Report.** `cd seo-agent && uv run python -m app.claim_pilot_eval sample.json > report.md`. The recommendation is
  `adopt`, `extend the pilot` or `do not adopt`: fewer than 10 drafts is always `extend the pilot`; a verifier that does
  not answer for more than 1 in 5 drafts is `do not adopt`.
- **Status (2026-12-17).** Not run yet: both switches are off and the live pilot needs the owner's yes. No numbers are
  claimed until the reviewed sample exists.

## Adoption decision

Decided from the report above once the sample exists. Until then the pilot stays off and opt-in only.
