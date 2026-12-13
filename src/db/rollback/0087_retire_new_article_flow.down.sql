-- Rollback of 0087_retire_new_article_flow.sql (manual). Only the catalogue rows come back, as migration 0041 seeded them;
-- deleted schedules are not restored. The flow and crew run again only with an SEO agent that still has them (before D-197).
INSERT INTO "crewai_crews" ("key", "label", "description", "categories", "definition", "created_by", "updated_by") VALUES
	('editorial', 'Editorial crew', 'Researches, writes, reviews and edits a new article from a calendar item.', ARRAY['content'], 'code', 'rollback 0087', 'rollback 0087')
	ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint
INSERT INTO "crewai_flows" ("key", "label", "description", "categories", "definition", "flow_name", "start", "crews", "created_by", "updated_by") VALUES
	('new_article_flow', 'New article', 'The Editorial crew researches, writes, reviews and edits a new article from a calendar item; the draft waits for review.', ARRAY['content'], 'code', 'new_article_flow', 'review', ARRAY['editorial'], 'rollback 0087', 'rollback 0087')
	ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0087_retire_new_article_flow.sql';
