## The writer's notes for the editor are listed apart from what needs checking (D-215, KAN-48, 2026-12-13)

- `src/lib/seo-intel/note-kind.ts`: `FACT_CHECK_REASONS` (the agent's texts), `noteKind`, `noteText`, `isWriterNote`,
  `splitNotes`.
- `src/app/admin/posts/[id]/CrewNotes.tsx`: count and list = what needs checking; writer's notes in a closed section.
- `src/components/seo/DiffReview.tsx`: writer's notes last with a "Writer's note" badge.
- Tests: `tests/draft-note-kinds.test.tsx` (reason texts equal to the agent's; the Terraform draft's 11 notes → 5 to
  check + 6 writer's notes; the panel's markup).
- Docs: `docs/seo/decisions/D-215-writer-notes-apart.md`.
