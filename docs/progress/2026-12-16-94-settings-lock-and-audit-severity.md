## Editorial settings saves take a lock; editorial audits get severities and commit with their change (Phase 15, 2026-12-16)

### Before

- Saving the editorial settings and pausing or resuming automation each read the stored settings, changed them in
  memory and wrote them back, with no lock. Two saves at the same moment could lose one of them, including a pause
  (G-CFG-8).
- Every editorial audit action was severity info, so Admin, Audit log could not pick out an unpublish, a refused
  publication or an emergency pause (G-EV-4).
- The calendar publication actions wrote their audit row on a separate connection, so an audit could stay when the
  change it described rolled back (G-EV-4).

### After

- `src/lib/editorial/settings.ts`: one `update()` takes a transaction-scoped advisory lock on the settings key, reads,
  changes and writes the value inside it. `saveEditorialSettings` and `setPaused` both use it, so concurrent saves
  are applied one after the other and none is lost.
- `src/lib/audit.ts`: editorial severities. Warnings: `seo.pause`, `seo.calendar.unpublished`,
  `seo.calendar.publish_refused`, `seo.calendar.publication_verification_failed`, `seo.draft.rollback`,
  `seo.mcp.grant_revoked`, `post.delete`, `news.job.rollback`. Notices: `seo.resume`, `seo.settings.update`, the
  calendar approvals, requests, cancellations, retries and rejections, `seo.draft.*`, `seo.links.auto_publish` and
  `post.publish.scheduled`. The rest of `seo.` stays info. The dashboard's security card reads only sign-ins, so it
  is unchanged.
- `src/lib/editorial/publication.ts`: the 13 audit calls pass the caller's database handle, so when a caller runs the
  action in a transaction the audit row commits or rolls back with it.

No migration. Rollback: revert the pull request.

### Tests

- `tests/editorial-automation.test.ts`: a pause, a settings save and a second pause at the same moment keep both the
  new limit and the pause. It fails on the old code ("expected null to be 3").
- `tests/audit-severity.test.ts` (new): the warning and notice mappings, unchanged mappings, and an audit written in a
  transaction that rolls back leaves no row while a committed one stays.
- A test that runs a whole calendar action inside a rolled-back transaction could not run on PGlite: a helper inside
  the action opens its own connection, and PGlite has one, so the test waits forever. The audit-level test covers
  the behaviour instead.
- tsc and eslint clean; audit-severity, editorial-publication, editorial-automation, security-admin and
  publishing-governance: 107 passed.

### Still open

The settings, pause and resume routes write their audit after the change commits (not in the same transaction), so
a crash between the two loses the audit row but never the change.
