## Self-maintaining technical content (Phase 13, D-356, 2026-12-16)

- Dependency inventory per published article, release checks, eight maintenance statuses, lab-tested corrections sent
  to editorial review (never applied to a live post without approval), shown in the post editor, the Calendar's
  Details and Needs attention, and to readers (last verification and tested versions).
- Daily SEO job `content_maintenance` (`content_maintenance_flow` in crewai mode); Check now in the editor.
- Migration 0105 (additive, three tables) with rollback `src/db/rollback/0105_content_maintenance.down.sql`.
- Tests: `tests/editorial-maintenance.test.ts` (an article passes; a simulated dependency change breaks its lab run; a
  correction is proposed, tested in the lab, approved; the next re-verification passes and readers see the new
  version; human edits discard a stale correction; a rejected correction is not proposed again), `tests/migration-0105.test.ts`.
