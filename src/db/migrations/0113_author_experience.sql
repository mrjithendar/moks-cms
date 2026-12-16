-- KAN-168 (docs/seo/decisions/D-388-author-experiences.md): per-author expertise, writing preferences and approved
-- experiences. An approved experience is a first-hand statement the author confirmed ("I ran Kafka on EKS in production
-- at <company> for two years"), with where it happened (scope), the subjects it is about (topics), when it happened and
-- an optional end of validity. In an article the crew writes, a first-person claim is supported only by a matching,
-- active approved experience of the item's author, a Lab recording or the author's notes (quality/facts.ts, claims.ts).
-- Additive only: two columns on author_profile with defaults and one new table; nothing existing is rewritten.
-- Only the author themselves or an admin approves or revokes an experience (src/lib/editorial/author-experience.ts),
-- each change audited. Revoked rows are kept (revoked_at), never deleted, so an earlier quality run stays explainable.
-- Rollback: src/db/rollback/0113_author_experience.down.sql (manual).
ALTER TABLE "author_profile" ADD COLUMN IF NOT EXISTS "expertise" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "author_profile" ADD COLUMN IF NOT EXISTS "writing_preferences" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "author_experience" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"author_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
	"statement" text NOT NULL CHECK (char_length("statement") BETWEEN 10 AND 1000),
	"scope" text DEFAULT '' NOT NULL CHECK (char_length("scope") <= 300),
	"topics" text[] DEFAULT '{}'::text[] NOT NULL,
	"happened_on" date,
	"expires_at" timestamp with time zone,
	"approved_by" text REFERENCES "user"("id") ON DELETE SET NULL,
	"approved_at" timestamp with time zone,
	"revoked_by" text REFERENCES "user"("id") ON DELETE SET NULL,
	"revoked_at" timestamp with time zone,
	"created_by" text REFERENCES "user"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "author_experience_author_idx" ON "author_experience" ("author_id", "created_at");
