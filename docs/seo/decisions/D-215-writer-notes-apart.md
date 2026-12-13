## D-215 The writer's notes for the editor are listed apart from what needs checking (2026-12-13, KAN-48)

- **Problem.** The editor's "AI draft notes: check these before publishing" listed every item the writer labelled
  (D-203) in one warning list. On the Terraform draft (81277a3c) 6 of the 11 were `editor_note` items ("Removed from
  the earlier draft …", "No search data was given …") that ask nothing of anyone, each ending with "A note from the
  writer for the editor." The count and the colour said 11 problems; 5 needed a person.
- **Decision.** The kind of a note is read from the fixed reason text the agent writes after the claim
  (`src/lib/seo-intel/note-kind.ts`, equal to `FACT_CHECK_REASONS` in `seo-agent/app/flows/draft_topic.py`; a test
  compares the two), so drafts already saved split the same way and no stored data changes.
  - Editor (`CrewNotes`): the count and the list are what needs checking (unsupported, not_run, author_confirm, every
    error, every other flag). The writer's notes follow in their own closed section, "Writer's notes for the editor
    (N): for information, nothing to fix", without the repeated reason. With writer's notes only, the panel says
    "nothing to check" and stays closed.
  - Review page (`DiffReview` flag list): writer's notes last, with a grey "Writer's note" badge.
  - A writer's note marked as an error stays with what needs checking.
- **Not changed.** What the writer labels, the flags stored and the approval gates: this is how they are shown.
