## Your skills keep versions, preview and roll back (D-393, KAN-183, 2026-12-16)

- Every change to a skill on Your skills is kept as an immutable version; existing skills are backfilled once.
- Each skill has "Versions, preview and roll back": preview shows what an agent would get, roll back writes the old
  text as a new version and is audited. The next run uses it.
- Migration 0115 (new table only). Rollback: revert, then `src/db/rollback/0115_skill_versions.down.sql`.
