-- D-139 (docs/PRIVACY.md): personal-data export and erasure. Additive and safe on a live database.
-- privacy_request: one row per export or erasure, for the person (Account settings) or by an admin (Admin → Privacy
-- requests). It never holds exported data: `result` has counts only. `email` is cleared when an erasure for that
-- address completes; `email_hash` (a keyed HMAC of the lower-cased address) stays so an admin can still confirm that an
-- address was erased. `user_id` has no foreign key: the record outlives the account it was about.
CREATE TABLE IF NOT EXISTS "privacy_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	-- export | erase
	"kind" text NOT NULL,
	-- pending (erasure waiting for its emailed link) | completed | cancelled | failed
	"status" text NOT NULL,
	"user_id" text,
	"email" text,
	"email_hash" text NOT NULL,
	-- self (the person, from Account settings) | admin (on their behalf)
	"requested_by" text NOT NULL,
	"actor_id" text,
	"actor" text,
	-- When the emailed link of a pending erasure stops working.
	"expires_at" timestamp with time zone,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "privacy_request_created_idx" ON "privacy_request" ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "privacy_request_email_hash_idx" ON "privacy_request" ("email_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "privacy_request_user_idx" ON "privacy_request" ("user_id", "kind", "status");--> statement-breakpoint
-- An erased person's comments stay, without their account (threads stay readable). Dropping NOT NULL only changes the
-- catalog; the foreign key is unchanged (deleting a user from Admin → Users still deletes their comments).
ALTER TABLE "comment" ALTER COLUMN "user_id" DROP NOT NULL;
