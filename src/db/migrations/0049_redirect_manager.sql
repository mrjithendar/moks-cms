-- D-122 (docs/seo/DECISIONS.md): Admin → AI & SEO → Redirects manages the `redirect` table. A row is still one source
-- path; it may now answer 410 Gone instead of redirecting (to_path is then ''), and it counts its hits. Additive only:
-- constant defaults, so no table rewrite, and rows recorded by slug changes keep working unchanged.
ALTER TABLE "redirect" ADD COLUMN IF NOT EXISTS "gone" boolean NOT NULL DEFAULT false;--> statement-breakpoint
ALTER TABLE "redirect" ADD COLUMN IF NOT EXISTS "hits" integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE "redirect" ADD COLUMN IF NOT EXISTS "last_hit_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "redirect" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone;--> statement-breakpoint
-- Who added the row in Admin → Redirects (their email); null for one recorded automatically by a slug change.
ALTER TABLE "redirect" ADD COLUMN IF NOT EXISTS "created_by" text;
