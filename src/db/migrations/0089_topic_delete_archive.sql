-- D-213 (docs/seo/decisions/D-213-topics-one-list-lifecycle.md, KAN-63): Editorial calendar → Topics lists every
-- topic and a person can delete one or archive a published one. Two more topic statuses:
--   deleted  — a person deleted the topic (its calendar item, drafts and never-live post went with it, D-203). The row
--              stays so topic discovery, which finds topics by fingerprint, never adds the same topic again; it is
--              hidden from every list.
--   archived — a published topic a person put away (its article stays live); listed under Topics → More → Archived.
-- Rollback: src/db/rollback/0089_topic_delete_archive.down.sql (manual).
ALTER TABLE "seo_topic_candidates" DROP CONSTRAINT IF EXISTS "seo_topic_candidates_status_check";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD CONSTRAINT "seo_topic_candidates_status_check" CHECK ("status" IN ('new', 'scheduled', 'rejected', 'routed', 'expired', 'deleted', 'archived'));
