-- KAN-183 (D-393): an immutable version history for the admin's skills (seo_agent_skills, D-96), so a skill can be
-- rolled back. Until now an edit overwrote the text and only bumped a counter, so an earlier version was lost.
--   * One row per content version of a skill: its description, instructions, agents and tags as they were, the sha256
--     of the instructions (the hash the SEO agent records per run in crew_skill_executions for an admin skill, so a run
--     can be matched to the exact text it got), why the version was made and by whom.
--   * Rows are never changed or deleted (trigger below): a rollback writes a new version with an earlier version's
--     content (rolled_back_from), so history only grows.
--   * No foreign key to seo_agent_skills: deleting an admin's own skill (or a retired default, D-365) keeps its history.
--   * The web app writes a version in the same statement that changes the skill (src/lib/seo-agent/skills.ts).
-- Backfill: every existing skill's current content becomes its current version (change 'backfill'). Earlier versions
-- were never stored, so they cannot be recovered. Additive: nothing existing changes. Rollback:
-- src/db/rollback/0115_skill_versions.down.sql (manual; drops the history, the skills themselves stay as they are).
CREATE TABLE IF NOT EXISTS "seo_agent_skill_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"skill_id" uuid NOT NULL,
	"name" text NOT NULL,
	"version" integer NOT NULL CHECK ("version" >= 1),
	"description" text NOT NULL,
	"instructions" text NOT NULL,
	"agents" text[] NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"sha256" text NOT NULL CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
	"change" text NOT NULL CHECK ("change" IN ('backfill', 'default', 'create', 'update', 'reset', 'rollback')),
	"rolled_back_from" integer CHECK ("rolled_back_from" IS NULL OR "rolled_back_from" >= 1),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	CONSTRAINT "seo_agent_skill_versions_skill_version" UNIQUE ("skill_id", "version")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_agent_skill_versions_name" ON "seo_agent_skill_versions" ("name", "version" DESC);--> statement-breakpoint
CREATE OR REPLACE FUNCTION "seo_agent_skill_versions_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'skill versions are immutable: write a new version instead (KAN-183)';
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "seo_agent_skill_versions_immutable" ON "seo_agent_skill_versions";--> statement-breakpoint
CREATE TRIGGER "seo_agent_skill_versions_immutable" BEFORE UPDATE OR DELETE ON "seo_agent_skill_versions"
	FOR EACH ROW EXECUTE FUNCTION "seo_agent_skill_versions_immutable"();--> statement-breakpoint
INSERT INTO "seo_agent_skill_versions" ("skill_id", "name", "version", "description", "instructions", "agents", "tags", "sha256", "change", "created_at", "created_by")
SELECT s."id", s."name", s."version", s."description", s."instructions", s."agents", s."tags",
	encode(sha256(convert_to(s."instructions", 'UTF8')), 'hex'), 'backfill', s."updated_at", s."updated_by"
FROM "seo_agent_skills" AS s
ON CONFLICT ("skill_id", "version") DO NOTHING;
