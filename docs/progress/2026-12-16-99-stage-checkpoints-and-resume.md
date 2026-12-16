## Resume a failed draft from the stage that failed (D-391, KAN-177, 2026-12-16)

- Calendar detail shows "Resume from failed stage" for a failed draft whose research finished. It reuses that research
  (no new research model calls) when the brief, notes, feedback and Lab setting are unchanged, else researches again.
- Admins only, audited, one resume at a time. Generate draft and Improve are unchanged. Automatic retries stay off.
- Migration 0114 (additive table `seo_flow_checkpoints`), rollback in `src/db/rollback/`.
