-- D-161 (docs/seo/DECISIONS.md): topic validation, a quality gate between topic selection and the editorial calendar.
-- seo_topic_candidates.validation: the gate's verdict for the topic (outcome valid / update_existing / technical /
-- rejected, each check with its result and evidence, the article it points at) and, when a person pressed Add anyway,
-- who, when and why (`override`). validated_at: when the gate last decided. recommendation_id: the Content audit or
-- Technical SEO recommendation the topic became instead of a calendar entry.
-- New status 'routed': the topic was not planned because an existing article should be updated instead (or the site's
-- own pages compete for it); its recommendation holds the suggestion.
-- Rollback: src/db/rollback/0072_topic_validation.down.sql (manual).
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "validation" jsonb;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "validated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "recommendation_id" uuid REFERENCES "seo_recommendations"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP CONSTRAINT IF EXISTS "seo_topic_candidates_status_check";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD CONSTRAINT "seo_topic_candidates_status_check" CHECK ("status" IN ('discovered', 'selected', 'rejected', 'scheduled', 'expired', 'routed'));
