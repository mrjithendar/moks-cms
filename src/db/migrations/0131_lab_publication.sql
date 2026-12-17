-- KAN-216 / D-421 (docs/seo/decisions/D-421-lab-experiment-code-publication.md): publishing the reproducible code,
-- sanitised results and teardown report of a Lab experiment to the experiment code repository through a reviewed pull
-- request. Each row is one bundle (identified by its digest) of one verified run: its files exactly as checked, the
-- findings that block it, the owner's approval of that digest, the review branch, pull request, reviewed head and the
-- immutable merge commit, the Git callbacks already applied, and the article revision the merged commit is linked to.
-- Rollback: pause the Git integration (LAB_PUBLISH=off); bundles stay here for retry; commits already in Git and the
-- experiment's infrastructure cleanup are not touched. The down migration refuses while any publication exists.
CREATE TABLE IF NOT EXISTS "lab_publication" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "experiment_id" text NOT NULL REFERENCES "lab_experiment"("experiment_id") ON DELETE RESTRICT,
  "run_id" uuid NOT NULL REFERENCES "lab_experiment_run"("id") ON DELETE RESTRICT,
  "summary_id" uuid NOT NULL REFERENCES "lab_benchmark_summary"("id") ON DELETE RESTRICT,
  "bundle_digest" text NOT NULL,
  "publish_version" text NOT NULL,
  "files" jsonb NOT NULL,
  "findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "status" text NOT NULL,
  "repo" text NOT NULL,
  "branch" text NOT NULL,
  "directory" text NOT NULL,
  "base_branch" text,
  "pr_number" integer,
  "pr_url" text,
  "head_sha" text,
  "merge_sha" text,
  "approved_digest" text,
  "approved_by" text,
  "approved_at" timestamp with time zone,
  "submitted_at" timestamp with time zone,
  "merged_at" timestamp with time zone,
  "attempts" integer DEFAULT 0 NOT NULL,
  "last_error" text,
  "last_error_code" text,
  "alerted_fingerprint" text,
  "alerted_at" timestamp with time zone,
  "deliveries" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "article_post_id" uuid REFERENCES "post"("id") ON DELETE RESTRICT,
  "article_revision_id" uuid REFERENCES "revision"("id") ON DELETE RESTRICT,
  "linked_by" text,
  "linked_at" timestamp with time zone,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_publication_status" CHECK ("status" IN ('blocked', 'ready', 'approved', 'submitted', 'merged', 'closed', 'failed', 'superseded')),
  CONSTRAINT "lab_publication_digest" CHECK ("bundle_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "lab_publication_blocked" CHECK (("status" <> 'blocked' OR jsonb_array_length("findings") > 0) AND ("status" IN ('blocked', 'superseded') OR jsonb_array_length("findings") = 0)),
  CONSTRAINT "lab_publication_approved" CHECK ("approved_at" IS NULL OR ("approved_by" IS NOT NULL AND "approved_digest" = "bundle_digest")),
  CONSTRAINT "lab_publication_needs_approval" CHECK ("status" NOT IN ('approved', 'submitted', 'merged', 'closed', 'failed') OR "approved_at" IS NOT NULL),
  CONSTRAINT "lab_publication_pr" CHECK ("status" NOT IN ('submitted', 'merged', 'closed') OR ("pr_number" IS NOT NULL AND "head_sha" ~ '^[0-9a-f]{40}$')),
  CONSTRAINT "lab_publication_merged" CHECK (("merge_sha" IS NULL OR "merge_sha" ~ '^[0-9a-f]{40}$') AND ("status" <> 'merged' OR ("merge_sha" IS NOT NULL AND "merged_at" IS NOT NULL))),
  CONSTRAINT "lab_publication_article" CHECK ("article_revision_id" IS NULL OR ("status" = 'merged' AND "article_post_id" IS NOT NULL AND "linked_at" IS NOT NULL))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_publication_once" ON "lab_publication" ("experiment_id", "bundle_digest");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_publication_experiment" ON "lab_publication" ("experiment_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_publication_pr" ON "lab_publication" ("repo", "pr_number") WHERE "pr_number" IS NOT NULL;
