## Article quality validation and human review (D-180, 2026-12-06)

- **Why.** The owner's Phase 7 brief: one shared validation service (content, SEO, images, workflow), a
  `visual_auditor_flow` that inspects the actual image files, the Editorial Quality Reviewer, mandatory failed or
  unverified checks blocking approval, human approval mandatory, manual correction and re-audit. No publishing.
- **What changed.**
  - Migration 0077 (rollback in `src/db/rollback/`): `seo_quality_runs` (one per post version: content hash, trigger,
    pending agent sources, readiness, approval), `seo_quality_checks` (status, explanation, evidence, check version,
    time), `seo_visual_audits` (one row per image). New pipeline state `ready_for_review` (text column, no constraint).
  - `src/lib/editorial/quality/`: `checks.ts` (catalogue of 40 checks, 27 mandatory; the rules, the agent results → statuses,
    readiness), `facts.ts`, `store.ts`, `service.ts` (start a run, kick off the two flows, unverified when a source
    cannot start or ends without reporting), `callbacks.ts` (images, one image's file as JPEG, article, results),
    `gate.ts` (`qualityGate`, `visualAuditGate`), `approve.ts` (Approve, Check again), `report.ts`, `settings.ts`.
  - `pipeline.ts`: with the gate on, `images_generated` → check run → `ready_for_review` / `validation_failed`; an edit
    re-checks; the worker tick polls running check runs. Off (default): unchanged.
  - Admin: Editorial calendar → Pipeline → an item (`/admin/calendar/pipeline/{id}`: checks by category with evidence,
    visual audit per image, Approve with a note, Check again); Settings → Editorial calendar → Quality review (gate
    switch, minimum image size, maximum file size, duplicate similarity: all empty). API
    `/api/admin/editorial/quality/{id}` (GET report, POST approve/rerun) and `/api/admin/editorial/quality/settings`.
  - seo-agent: `app/flows/quality.py` (`visual_auditor_flow`, `editorial_quality_flow` on the D-175 agents with the
    `task:visual-audit` / `task:quality-review` skills), webapp callbacks, SPECS/FLOW_INFO/metrics.
  - Tests: `tests/article-quality.test.ts` (rules, unsupported claims, missing evidence, image metadata, visual audit
    failures, unverified results, approval blocking, pipeline end to end), `seo-agent/tests/test_quality_flows.py`.
  - Docs: `docs/seo/EDITORIAL_AUTOMATION.md`, `docs/seo/CREWS.md`, D-180.
- **Manual steps.** None to deploy. To use it: Settings → Editorial calendar → Quality review → switch the gate on
  (and set any limits you want checked). The Visual Auditor needs a vision-capable model behind `cms-vision` (by
  default `LITELLM_MODEL`); without one every visual check is unverified and items stop at Validation failed.
