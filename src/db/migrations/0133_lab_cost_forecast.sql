-- KAN-219 / D-424 (docs/seo/decisions/D-424-lab-cost-forecast.md): what a Lab verification costs and what the next
-- one will. Additive only: four new tables, nothing existing changes, nothing here moves money or calls a provider.
-- lab_cost_run_link attributes one Lab run (lab_execution_outcome.run_id) to its experiment, article and configuration
--   (recipe@version and model), the benchmark controls digest it ran under, the flow runs whose LiteLLM calls served
--   it and the seconds its cleanup took. The Lab Manager writes it (not wired yet, D-424 "Not wired").
-- lab_cost_invoice and lab_cost_invoice_line are settled charges: an invoice header (currency, total, price date) and
--   its lines, each optionally settling one accrued charge key (a LiteLLM request, a Phase 31 billing line). A line is
--   stored once per invoice and line id, so a replayed invoice never counts twice; a charge settled by several delayed
--   partial lines counts their sum, and only once one of them is final does the settled sum replace the estimate.
-- lab_cost_forecast keeps each forecast an admin recorded before approving an experiment, apart from accrued and
--   settled amounts, with its method, currency, price date and interval; an unknown forecast stores no number.
-- Rollback (the ticket's): LAB_COST_FORECAST off (the default) shows the approved static estimate and asks for manual
-- review where it is unknown; nothing is deleted. Schema rollback: src/db/rollback/0133_lab_cost_forecast.down.sql.
CREATE TABLE IF NOT EXISTS "lab_cost_run_link" (
  "run_id" text PRIMARY KEY NOT NULL,
  "experiment_id" text,
  "article_id" text,
  "config_key" text NOT NULL,
  "model" text,
  "controls_digest" text,
  "flow_run_ids" text[] DEFAULT '{}'::text[] NOT NULL,
  "cleanup_seconds" integer,
  "recorded_by" text,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_cost_run_link_config_check" CHECK ("config_key" ~ '^[a-z0-9][a-z0-9@._:/-]{1,119}$'),
  CONSTRAINT "lab_cost_run_link_controls_check" CHECK ("controls_digest" IS NULL OR "controls_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "lab_cost_run_link_cleanup_check" CHECK ("cleanup_seconds" IS NULL OR "cleanup_seconds" >= 0)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_cost_run_link_experiment" ON "lab_cost_run_link" ("experiment_id") WHERE "experiment_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_cost_run_link_config" ON "lab_cost_run_link" ("config_key");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_cost_invoice" (
  "invoice_id" text PRIMARY KEY NOT NULL,
  "provider" text NOT NULL,
  "currency" text NOT NULL,
  "total" numeric(14, 6) NOT NULL,
  "price_date" date NOT NULL,
  "recorded_by" text,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_cost_invoice_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "lab_cost_invoice_provider_check" CHECK ("provider" ~ '^[a-z0-9][a-z0-9-]{1,39}$')
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_cost_invoice_line" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "invoice_id" text NOT NULL REFERENCES "lab_cost_invoice"("invoice_id") ON DELETE RESTRICT,
  "line_id" text NOT NULL,
  "settles_key" text,
  "source" text NOT NULL,
  "experiment_id" text,
  "run_id" text,
  "article_id" text,
  "amount" numeric(14, 6) NOT NULL,
  "final" boolean DEFAULT false NOT NULL,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_cost_invoice_line_source_check" CHECK ("source" IN ('llm', 'cloud', 'cleanup', 'other'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_cost_invoice_line_once" ON "lab_cost_invoice_line" ("invoice_id", "line_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_cost_invoice_line_settles" ON "lab_cost_invoice_line" ("settles_key") WHERE "settles_key" IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_cost_forecast" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "experiment_id" text NOT NULL,
  "config_key" text NOT NULL,
  "method" text NOT NULL,
  "state" text NOT NULL,
  "currency" text,
  "price_date" date,
  "verifications" integer NOT NULL,
  "point" numeric(14, 6),
  "low" numeric(14, 6),
  "high" numeric(14, 6),
  "duration_seconds" numeric(14, 3),
  "basis" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_cost_forecast_method_check" CHECK ("method" IN ('baseline', 'candidate', 'static')),
  CONSTRAINT "lab_cost_forecast_state_check" CHECK ("state" IN ('forecast', 'unknown')),
  CONSTRAINT "lab_cost_forecast_known_check" CHECK ("state" = 'unknown' OR ("point" IS NOT NULL AND "currency" ~ '^[A-Z]{3}$')),
  CONSTRAINT "lab_cost_forecast_unknown_check" CHECK ("state" = 'forecast' OR ("point" IS NULL AND "low" IS NULL AND "high" IS NULL)),
  CONSTRAINT "lab_cost_forecast_verifications_check" CHECK ("verifications" >= 1)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_cost_forecast_experiment" ON "lab_cost_forecast" ("experiment_id", "created_at");
