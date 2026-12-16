## Phase 12: governed rollback of a calendar post

- **What:** one action rolls a published calendar post back to an earlier version that the item published:
  Pipeline → Publication → "Earlier published versions" → Roll back to this version, or
  `POST /api/admin/editorial/items/{id}/publication {action: "rollback", version, expectedVersion, reason}`.
- **Controls:** an admin signed in as themselves (API keys, the automation and flows are refused), a reason, the
  version the person saw (a newer save is refused), and only versions with a `published` or `rolled_back` governance
  record and a saved revision. The URL never moves. In one transaction: the restored content's hash must equal the
  published one, the person's approval is recorded and a `rolled_back` record is appended. Then the live check runs
  again; nothing is published again.
- **No migration.** History is kept: the rollback is a new revision.
- **Tests:** `tests/editorial-publication.test.ts` "rollback to an earlier published version (D-354)": exact restore
  with approval and records, refused actors and empty reason, stale view, version never published, changed URL, two
  rollbacks at once, unpublished post. D-354 has the rules.
