## Phase 12: publishing status and record in the Publication panel (D-354, 2026-12-18)

- **What:** Pipeline → Publication now opens with "Publishing status:" and the item's governance status in words
  (one of the ten statuses: Draft, Awaiting review, Changes requested, Approved, Scheduled, Publishing, Published,
  Failed, Withdrawn, Archived), and ends with "Publishing record": the newest 20 immutable governance records with
  time, event in words, who acted, the post version and the reason. Both are read-only. Until now these were only in
  the publication API (`publicationView().governance`). No migration, no new route, no tabs or sidebars.
- **Files:** `src/lib/editorial/governance.ts` (`AUDIT_EVENT_LABELS`), `src/lib/editorial/publication.ts`
  (`labels.audit` in the view), `src/components/editorial/GovernanceSummary.tsx` (new, pure),
  `src/components/editorial/PublicationPanel.tsx`, `src/lib/user-guide.ts`, D-354, the Phase 12 tracker section.
- **Tests:** `tests/publication-governance-view.test.tsx` (new) draws the status line and the record; the view test
  in `tests/publishing-governance.test.ts` checks the event words the API sends.
- **Tracker:** Phase 12 has no outstanding requirement left; #663 added to its summary row.
