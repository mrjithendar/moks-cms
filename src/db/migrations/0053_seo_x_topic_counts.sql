-- X topic spikes (D-140, docs/seo/X_TOPICS.md): posts per UTC day on X for each topic the owner set, one row per topic
-- and day (the latest complete day of each check). Written by src/lib/seo-intel/x-topics.ts. Additive only.
-- Rollback: src/db/rollback/0053_seo_x_topic_counts.down.sql (manual).
CREATE TABLE IF NOT EXISTS "seo_x_topic_counts" (
	-- the topic's label (Settings: "Label | query", or the query itself)
	"topic" text NOT NULL,
	-- the X search query that was counted
	"query" text NOT NULL,
	-- the latest complete UTC day of the check
	"day" date NOT NULL,
	"posts" integer NOT NULL,
	-- median posts per day over the complete days before "day"; null with only one complete day
	"baseline" double precision,
	-- posts / max(baseline, 1)
	"ratio" double precision,
	-- reached the owner's spike ratio (and minimum posts) when checked
	"spike" boolean DEFAULT false NOT NULL,
	-- every bucket X returned: [{ "start", "end", "posts" }]
	"days" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seo_x_topic_counts_pkey" PRIMARY KEY ("topic", "day")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_x_topic_counts_day_idx" ON "seo_x_topic_counts" ("day");
