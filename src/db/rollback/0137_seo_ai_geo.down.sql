-- Rollback of 0137_seo_ai_geo.sql (KAN-223, D-428): drops the budget approvals, collection runs and query sets. Paid
-- collection then has no reviewed query set and no approved budget, so the weekly AI visibility job asks nothing (the
-- safe state; switch AI visibility off first: Settings → AI & drafts → AI visibility). The dated observations
-- (seo_ai_observation) are KEPT, as the ticket asks: they have no foreign key to the dropped tables and keep their query
-- version, provider, date and citations. The editorial decisions on its suggestions stay in seo_recommendations
-- (category ai_answer) and the audit log keeps every seo.ai_visibility.* entry. Removing the observations too is a
-- separate, manual decision:
--   DROP TABLE seo_ai_observation;  (written without IF EXISTS on purpose: rollback tests read only executed drops)
DROP TABLE IF EXISTS "seo_ai_collection_run";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_ai_budget_approval";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_ai_query_set_item";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_ai_query_set";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0137_seo_ai_geo.sql';
