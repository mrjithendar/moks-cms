-- Rollback of 0113_author_experience.sql (manual): approved experiences, expertise and writing preferences go. The
-- author profiles' other fields, posts, drafts and quality runs are untouched; first-person claims in crew drafts are
-- then supported only by the Lab or the author's notes again (the behaviour before KAN-168).
DROP TABLE IF EXISTS "author_experience";--> statement-breakpoint
ALTER TABLE "author_profile" DROP COLUMN IF EXISTS "writing_preferences";--> statement-breakpoint
ALTER TABLE "author_profile" DROP COLUMN IF EXISTS "expertise";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0113_author_experience.sql';
