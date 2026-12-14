-- D-280 (docs/seo/decisions/D-280-one-title-per-topic.md, KAN-118): a person's topic keeps its title as written, and
-- the drafting crew may not reword it. One draft written before this took the crew's rewording ("… and proof arm64
-- runs"); its post goes back to the person's title, which its calendar item and topic still hold. Only that post, only
-- while it is an unpublished draft with exactly the crew's title. The version goes up, so an editor open on the old
-- version is asked to reload instead of saving the old title back.
-- Rollback: src/db/rollback/0092_person_title_kept.down.sql (manual).
UPDATE "post" p SET "title" = c."title", "version" = p."version" + 1, "saved_at" = now()
FROM "seo_editorial_calendar" c
WHERE c."id" = 'a3ca1c5b-6364-4dd9-b4cd-01093d6b8b8d' AND p."id" = c."post_id" AND p."deleted_at" IS NULL AND p."status" IN ('draft', 'review')
  AND p."title" = 'Test multi-arch Docker image locally before you push: BuildKit, QEMU and proof arm64 runs'
  AND c."title" = 'Testing a multi-arch container image locally before you push: BuildKit, QEMU and proving arm64 really runs';
