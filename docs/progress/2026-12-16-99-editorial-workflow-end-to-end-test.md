## KAN-167: the whole editorial workflow tested end to end in isolation (D-397 part 2, 2026-12-16)

D-397. Enterprise hardening requirement 22 (epic KAN-158), the independent review's section 4. No migration.

- New: `tests/editorial-workflow-e2e.test.ts`. One topic runs Discovery → Validation → Content decision → Scheduling →
  Research → Writing → Images → Lab → Quality → Approval → Publishing → Live verification → Maintenance through the
  web app's entry points; the review's eleven failure scenarios; the key assertion (each of the seven critical checks
  failed, gate on and off, before and after scheduling: no automatic path publishes); a queued Publish; controls that
  show the same automation publishes when nothing failed; a hash regression test.
- Found: with the quality gate on, a scheduled post never published by itself, because scheduling set the publication
  time, which was part of the quality content hash, so the checks went stale and nothing ran them again. Changed:
  `src/lib/editorial/quality/facts.ts`, `service.ts`, `gate.ts`, `report.ts`, `claim-review.ts`,
  `src/lib/editorial/pipeline.ts`. The publication time is left out; old runs stay current.
- Against the code before the fix, 15 of the 41 workflow tests fail (the whole workflow, the failed-publishing scenario's
  final publish, the 12 after-scheduling key cases and the gate-on control); with it all pass.
- Not covered and not faked: the agent's flows and crews, real model output, the real Lab sandbox, real image models,
  the real public site (seo-agent pytest, the browser job and the owner's checks cover those).
- Seen on the way, reported to KAN-164: a paraphrase with the same three numbers was judged to contradict the claim.
- Rollback: revert the commit.
