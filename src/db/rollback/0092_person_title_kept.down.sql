-- Rollback of 0092_person_title_kept.sql (manual). The post takes the crew's title back.
UPDATE "post" p SET "title" = 'Test multi-arch Docker image locally before you push: BuildKit, QEMU and proof arm64 runs', "version" = p."version" + 1, "saved_at" = now()
FROM "seo_editorial_calendar" c
WHERE c."id" = 'a3ca1c5b-6364-4dd9-b4cd-01093d6b8b8d' AND p."id" = c."post_id" AND p."deleted_at" IS NULL AND p."status" IN ('draft', 'review')
  AND p."title" = 'Testing a multi-arch container image locally before you push: BuildKit, QEMU and proving arm64 really runs';--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0092_person_title_kept.sql';
