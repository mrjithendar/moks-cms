-- KAN-195 / D-430 (docs/seo/decisions/D-430-moks-labs-watermark-pipeline.md): the MOKS-Labs watermark. Branding
-- settings are versioned (one active row; edits add a version, a rollback re-activates an earlier one as a new
-- version). Each published Lab visual is a branded derivative of the private sanitised master in lab_media_asset: its
-- own bytes and SHA-256 beside the master's, the settings version and digest it was made with, where the mark went and
-- on which tone, the transformation history and the per-frame check that the mark is present and nothing else changed.
-- Masters are never written and never stored in public R2; only derivatives are. A derivative is made from the master
-- every time, so regeneration gives exactly one mark.
-- Rollback: turn watermarking off in the Lab settings (public exports pause; masters stay private), or re-activate an
-- earlier settings version and regenerate after review. The down migration refuses while any derivative exists.
CREATE TABLE IF NOT EXISTS "lab_brand_settings" (
  "version" integer PRIMARY KEY NOT NULL,
  "settings" jsonb NOT NULL,
  "digest" text NOT NULL,
  "active" boolean DEFAULT false NOT NULL,
  "note" text,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_brand_version" CHECK ("version" > 0),
  CONSTRAINT "lab_brand_digest" CHECK ("digest" ~ '^[0-9a-f]{64}$')
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_brand_settings_active" ON "lab_brand_settings" ("active") WHERE "active";--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_media_derivative" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "asset_id" uuid NOT NULL REFERENCES "lab_media_asset"("id") ON DELETE RESTRICT,
  "experiment_id" text NOT NULL,
  "run_id" uuid NOT NULL,
  "variant" text NOT NULL,
  "status" text NOT NULL,
  "master_sha256" text NOT NULL,
  "sha256" text,
  "bytes" integer,
  "content_type" text,
  "width" integer,
  "height" integer,
  "frames" integer,
  "body" bytea,
  "brand_version" integer NOT NULL,
  "brand_digest" text NOT NULL,
  "placement" jsonb,
  "tone" text,
  "transform" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "verification" jsonb,
  "r2_key" text,
  "error" text,
  "article_post_id" uuid,
  "article_revision" text,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "published_at" timestamp with time zone,
  "retired_at" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_derivative_variant" CHECK ("variant" IN ('article', 'preview', 'thumbnail', 'download', 'export')),
  CONSTRAINT "lab_derivative_status" CHECK ("status" IN ('ready', 'published', 'failed', 'retired')),
  CONSTRAINT "lab_derivative_sha" CHECK ("master_sha256" ~ '^[0-9a-f]{64}$' AND ("sha256" IS NULL OR "sha256" ~ '^[0-9a-f]{64}$')),
  CONSTRAINT "lab_derivative_not_master" CHECK ("sha256" IS NULL OR "sha256" <> "master_sha256"),
  CONSTRAINT "lab_derivative_failed" CHECK (("status" = 'failed') = ("error" IS NOT NULL)),
  CONSTRAINT "lab_derivative_made" CHECK ("status" IN ('failed', 'retired') OR ("sha256" IS NOT NULL AND "bytes" IS NOT NULL AND "content_type" IS NOT NULL AND "verification" IS NOT NULL)),
  CONSTRAINT "lab_derivative_published" CHECK (("status" = 'published') = ("r2_key" IS NOT NULL)),
  CONSTRAINT "lab_derivative_brand" CHECK ("brand_digest" ~ '^[0-9a-f]{64}$')
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_media_derivative_once" ON "lab_media_derivative" ("asset_id", "variant", "brand_digest", "master_sha256") WHERE "status" IN ('ready', 'published');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_media_derivative_asset" ON "lab_media_derivative" ("asset_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_media_derivative_sha" ON "lab_media_derivative" ("sha256") WHERE "sha256" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_media_derivative_experiment" ON "lab_media_derivative" ("experiment_id", "status");
