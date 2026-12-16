-- KAN-180 / D-392 (docs/seo/decisions/D-392-execution-timeline.md): a Calendar item's execution timeline lists the
-- audited admin actions on the item, its topics and its drafts (audit_log.target). One partial index so that lookup
-- does not scan the whole audit log. Additive only: no column, no data change. Rollback:
-- src/db/rollback/0116_audit_target_index.down.sql (drops the index).
CREATE INDEX IF NOT EXISTS "audit_target_created_idx" ON "audit_log" ("target", "created_at") WHERE "target" IS NOT NULL;
