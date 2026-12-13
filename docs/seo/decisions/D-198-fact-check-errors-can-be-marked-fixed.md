## D-198 A person can mark a fact-check error fixed; old lab errors are warnings (2026-12-13, KAN-36)

- **Problem.** "CI/CD Tools Compared" (Validation failed since 12-07) and "Terraform & IaC" (since 12-04) could never
  leave Validation failed. The content checks (eligibility.ts `contentIssues`, the pipeline, a person's Schedule) count
  the error flags stored on the item's latest AI draft (`seo_drafts.flags`), and nothing cleared one: an edit of the post
  re-validated against the same stored flags, and the editor showed "Must fix" with no way to say it was fixed. Flags
  stored before a rule changed stayed errors for good: Terraform's two were `terraform: command not found` from before
  D-158 (a missing tool is a warning, and terraform is in the lab). Only a full regenerate got out.
- **Decision.** In the post editor's "AI draft notes", an admin presses **Mark fixed** on a "Must fix" error (or on
  "Incomplete") after correcting the article. The flag stays on the draft with `resolved: {by, label, at}`, is shown
  struck through with who marked it, and never blocks again (`draft-flags.ts blockingFlag`, used by validation, the
  pipeline's readiness query and Schedule; the quality gate's factual check skips it; the review page shows it as
  "fixed"). Copies of the same note (handoff.ts `uniqueNotes`) are marked together. A Validation-failed item goes back to
  "images generated" at once, with a history row naming the person, and the tick checks it again. Audited as
  `editorial.draft_flag.resolve`. Admins only; no flow or agent can resolve a flag. The quality report still counts the
  errors the crew made.
- **Migration 0088** (data only): stored lab errors of the kinds the lab now records as warnings (exit 127 "command not
  found", D-158; "Read-only file system", D-195) become warnings with `reclassified: "D-198"`; Validation-failed items
  whose note is only "The draft has N fact-check error(s)." are checked again. Other lab failures stay errors.
- **Not changed.** A real failed lab command and the reviewer's errors still block until a person fixes the text and
  marks them fixed. Rollback: `src/db/rollback/0088_resolved_draft_flags.down.sql`.
