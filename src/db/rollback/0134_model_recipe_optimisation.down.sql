-- Rollback of 0134_model_recipe_optimisation.sql (KAN-220, D-425): drops the pinned baselines, the recorded paired
-- measurements, the recommendations and the rollouts. The ticket's rollback does not need this (MODEL_OPT_TRIALS off
-- and Stop trials and restore pinned keep everything as evidence); run it only to remove the feature, after exporting
-- the comparison evidence if it is still wanted, and after reversing any open rollout (a runtime setting an applied
-- rollout changed is not restored by dropping these tables). Nothing else changes.
DROP TABLE IF EXISTS "model_opt_rollout";--> statement-breakpoint
DROP TABLE IF EXISTS "model_opt_recommendation";--> statement-breakpoint
DROP TABLE IF EXISTS "model_opt_measurement";--> statement-breakpoint
DROP TABLE IF EXISTS "model_opt_baseline";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0134_model_recipe_optimisation.sql';
