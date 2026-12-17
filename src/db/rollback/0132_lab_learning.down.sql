-- Rollback of 0132_lab_learning.sql (KAN-218, D-423): drops the recipe proposals and the execution history. The ticket's
-- rollback does not need this (LAB_LEARNING_SUGGESTIONS and LAB_EVIDENCE_REUSE off keep the history); run it only to
-- remove the feature, after exporting lab_execution_outcome if the history is still wanted. No recipe is touched: the
-- recipes stay in Git as they were reviewed. The audit log keeps every lab.learning.* entry.
DROP TABLE IF EXISTS "lab_recipe_proposal";--> statement-breakpoint
DROP TABLE IF EXISTS "lab_execution_outcome";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0132_lab_learning.sql';
