-- Newsletter (Mailchimp) and browser notifications for new posts (D-187). Readers' email addresses are never stored here:
-- they go straight to the Mailchimp audience. push_subscription holds anonymous browser subscriptions; post_announcement
-- makes "announce a post when it first goes live" happen once.
CREATE TABLE IF NOT EXISTS "push_subscription" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "endpoint" text NOT NULL,
  "p256dh" text NOT NULL,
  "auth" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_success_at" timestamp with time zone,
  "failures" integer DEFAULT 0 NOT NULL,
  CONSTRAINT "push_subscription_endpoint_unique" UNIQUE("endpoint")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "post_announcement" (
  "post_id" uuid PRIMARY KEY NOT NULL REFERENCES "post"("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "email_status" text,
  "email_campaign_id" text,
  "email_web_id" text,
  "email_error" text,
  "push_status" text,
  "push_sent" integer DEFAULT 0 NOT NULL,
  "push_removed" integer DEFAULT 0 NOT NULL,
  "push_failed" integer DEFAULT 0 NOT NULL,
  "done_at" timestamp with time zone
);
