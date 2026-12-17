-- Rollback of 0127_lab_experiment.sql (KAN-211, D-416). The first rollback is LAB_CLOUD_PLANNING=off, which keeps every
-- draft, plan and waiting reason and starts nothing. Running this file instead removes the designed experiments and
-- their queued stage jobs; no cloud resource exists because of them (nothing in Phase 32 provisions), and the audit
-- log keeps every lab.experiment.* entry.
DROP TABLE IF EXISTS "lab_experiment_stage";--> statement-breakpoint
DROP TABLE IF EXISTS "lab_experiment";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0127_lab_experiment.sql';
