import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { InvoiceItem, InvoiceSeller } from "../lib/invoice-math";


const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

// --- Better Auth (email + password, admin plugin, database rate limiting) -------------

export type SocialLinks = {
  github?: string;
  linkedin?: string;
  x?: string;
  youtube?: string;
  instagram?: string;
  facebook?: string;
  bluesky?: string;
  mastodon?: string;
};

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  // Private account profile (shown on /account; the public byline lives in author_profile).
  bio: text("bio").notNull().default(""),
  website: text("website"),
  socialLinks: jsonb("social_links").$type<SocialLinks>().notNull().default({}),
  // admin plugin
  role: text("role").notNull().default("user"),
  banned: boolean("banned").default(false),
  banReason: text("ban_reason"),
  banExpires: ts("ban_expires"),
  /** Unused since comments dropped Turnstile (kept to avoid a destructive migration). */
  humanVerifiedAt: ts("human_verified_at"),
});

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: ts("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    impersonatedBy: text("impersonated_by"),
  },
  (t) => [index("session_user_idx").on(t.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: ts("access_token_expires_at"),
    refreshTokenExpiresAt: ts("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("account_user_idx").on(t.userId)],
);

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: ts("expires_at").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const rateLimit = pgTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

// --- Publication --------------------------------------------------------------------

/** Public author profile for a user with role author or admin. */
export const authorProfile = pgTable("author_profile", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  slug: text("slug").notNull().unique(),
  displayName: text("display_name").notNull(),
  jobTitle: text("job_title"),
  bio: text("bio").notNull().default(""),
  sameAs: jsonb("same_as").$type<string[]>().notNull().default([]),
  /** KAN-168: subjects the author writes about from experience (the writer reads them; never shown to readers). */
  expertise: text("expertise").array().notNull().default(sql`'{}'::text[]`),
  /** KAN-168: how the author likes to be written for (tone, words to avoid…), handed to the writer as data. */
  writingPreferences: text("writing_preferences").notNull().default(""),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/**
 * KAN-168 (D-388): a first-hand statement the author confirmed. In a crew draft a first-person claim is supported
 * only by a matching active experience (approved, not revoked, not expired, not about another organisation), a Lab
 * recording or the author's notes. Rows are revoked, never deleted.
 */
export const authorExperience = pgTable(
  "author_experience",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    authorId: text("author_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    statement: text("statement").notNull(),
    /** Where it happened (company, team, environment). A claim naming another organisation is not supported by it. */
    scope: text("scope").notNull().default(""),
    /** The subjects it is about; an article gets the experiences whose topics or words match it. */
    topics: text("topics").array().notNull().default(sql`'{}'::text[]`),
    happenedOn: date("happened_on", { mode: "string" }),
    expiresAt: ts("expires_at"),
    approvedBy: text("approved_by").references(() => user.id, { onDelete: "set null" }),
    approvedAt: ts("approved_at"),
    revokedBy: text("revoked_by").references(() => user.id, { onDelete: "set null" }),
    revokedAt: ts("revoked_at"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("author_experience_author_idx").on(t.authorId, t.createdAt)],
);

/** A cited source. `publisher` is left out when the source names none (D-188); older rows may hold "". */
export type Source = { title: string; url: string; publisher?: string };
export type Correction = { date: string; note: string };
/** Cover image. `focalX`/`focalY` (0–100, default 50) keep the subject in view when cards crop it. */
export type FeaturedImage = { src: string; alt: string; width: number; height: number; focalX?: number; focalY?: number };

export const post = pgTable(
  "post",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    collection: text("collection").notNull(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    body: text("body").notNull().default(""),
    category: text("category").notNull(),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    contentType: text("content_type").notNull(),
    status: text("status").notNull().default("draft"),
    publishedAt: ts("published_at"),
    /** Substantive-update time shown to readers (not every save). */
    updatedAt: ts("updated_at"),
    canonicalUrl: text("canonical_url"),
    featuredImage: jsonb("featured_image").$type<FeaturedImage | null>(),
    sources: jsonb("sources").$type<Source[]>().notNull().default([]),
    corrections: jsonb("corrections").$type<Correction[]>().notNull().default([]),
    sponsored: boolean("sponsored").notNull().default(false),
    sponsor: text("sponsor"),
    related: text("related").array().notNull().default(sql`'{}'::text[]`),
    /** Overrides for search results and social cards; empty → title/description/cover are used. */
    seoTitle: text("seo_title"),
    seoDescription: text("seo_description"),
    /** Optional focus keyphrase the editor's live SEO analysis checks (D-134). Not shown to readers. */
    focusKeyphrase: text("focus_keyphrase"),
    socialTitle: text("social_title"),
    socialDescription: text("social_description"),
    socialImage: jsonb("social_image").$type<FeaturedImage | null>(),
    /** Published but kept out of search results (noindex, not in sitemaps). */
    noindex: boolean("noindex").notNull().default(false),
    /** Members only: signed-out readers see the first part and a sign-in prompt (lib/members.ts). */
    membersOnly: boolean("members_only").notNull().default(false),
    /** How much of a members-only post is public, in percent; null = the site default. */
    previewPercent: integer("preview_percent"),
    /** Discussion under the post: open, locked (shown, no new comments or edits) or closed (not shown). */
    discussion: text("discussion").notNull().default("open"),
    /** One of the site's key articles (D-127): internal-link priority bonus and a stale reminder. Not shown to readers. */
    cornerstone: boolean("cornerstone").notNull().default(false),
    /** Extra schema.org JSON-LD typed in the editor (D-130), checked by lib/seo/custom-jsonld.ts; null = none. */
    customJsonLd: text("custom_json_ld"),
    /** Optimistic concurrency: incremented by every committed save. */
    version: integer("version").notNull().default(1),
    /** In the trash (hidden everywhere; restorable) since this time. */
    deletedAt: ts("deleted_at"),
    authorId: text("author_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    savedAt: ts("saved_at").notNull().defaultNow(),
    /**
     * Sticky post (D-128): when an admin pinned it; null = not pinned. Pinned posts are listed first on the homepage and
     * their collection and category listings, most recently pinned first (lib/content/pins.ts).
     */
    pinnedAt: ts("pinned_at"),
    /** Optional end of the pin; once past (compared in UTC), the post is listed by date again. Null = until unpinned. */
    pinnedUntil: ts("pinned_until"),
  },
  (t) => [
    uniqueIndex("post_collection_slug_idx").on(t.collection, t.slug),
    index("post_status_published_idx").on(t.status, t.publishedAt),
  ],
);

export const page = pgTable("page", {
  slug: text("slug").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  body: text("body").notNull().default(""),
  updatedAt: ts("updated_at"),
  savedAt: ts("saved_at").notNull().defaultNow(),
  seoTitle: text("seo_title"),
  seoDescription: text("seo_description"),
  featuredImage: jsonb("featured_image").$type<FeaturedImage | null>(),
  noindex: boolean("noindex").notNull().default(false),
  /** Order in the "Publication info" navigation (lower first). */
  sortOrder: integer("sort_order").notNull().default(100),
  version: integer("version").notNull().default(1),
  deletedAt: ts("deleted_at"),
});

/** Committed versions of posts and pages (a snapshot per save, publish, schedule or restore). */
export const revision = pgTable(
  "revision",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entity: text("entity").notNull(),
    entityId: text("entity_id").notNull(),
    version: integer("version").notNull(),
    reason: text("reason").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    authorId: text("author_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("revision_entity_idx").on(t.entity, t.entityId, t.createdAt)],
);

/** One working copy per user and document; never visible to readers until committed. */
export const autosave = pgTable(
  "autosave",
  {
    entity: text("entity").notNull(),
    entityId: text("entity_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    baseVersion: integer("base_version").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    savedAt: ts("saved_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "autosave_pk", columns: [t.entity, t.entityId, t.userId] })],
);

/** Background jobs with retries (IndexNow submissions). Pending jobs are de-duplicated by dedupeKey. */
export const job = pgTable(
  "job",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    dedupeKey: text("dedupe_key"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    runAt: ts("run_at").notNull().defaultNow(),
    lockedUntil: ts("locked_until"),
    lastError: text("last_error"),
    createdAt: ts("created_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
    /** D-171: the traceparent of whoever queued the job; the CrewAI run that ran its last attempt. */
    traceparent: text("traceparent"),
    flowRunId: uuid("flow_run_id"),
  },
  (t) => [index("job_due_idx").on(t.status, t.runAt)],
);

export const setting = pgTable("setting", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: text("updated_by"),
});

/**
 * Site configuration (Admin → Appearance). Two rows: "published" (what readers see) and "draft" (shared by
 * admins, private). `version` increments on every write and guards against conflicting edits; the draft's
 * `base_version` is the published version it started from. Published history lives in `revision`
 * (entity "site-config").
 */
export const siteConfig = pgTable("site_config", {
  key: text("key").primaryKey(),
  config: jsonb("config").$type<Record<string, unknown>>().notNull(),
  schemaVersion: integer("schema_version").notNull(),
  version: integer("version").notNull(),
  baseVersion: integer("base_version").notNull().default(0),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: text("updated_by"),
});

export const comment = pgTable(
  "comment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    postId: uuid("post_id")
      .notNull()
      .references(() => post.id, { onDelete: "cascade" }),
    /** Null once the author's personal data was erased (D-139): the comment stays, shown as from a former member. */
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    /** Markdown source; rendered (and sanitised) on every read. Emptied when the author deletes the comment. */
    body: text("body").notNull(),
    /** pending → approved ⇄ hidden | removed. Older rows may also be rejected or spam (treated like removed). */
    status: text("status").notNull().default("pending"),
    createdAt: ts("created_at").notNull().defaultNow(),
    moderatedAt: ts("moderated_at"),
    moderatedBy: text("moderated_by"),
    /** The comment this one replies to (same post: enforced by the composite foreign key below) and its thread root. */
    parentId: uuid("parent_id"),
    rootId: uuid("root_id"),
    /** Real nesting depth (0 = top level); the page indents at most MAX_DISPLAY_DEPTH levels. */
    depth: integer("depth").notNull().default(0),
    editedAt: ts("edited_at"),
    /** Deleted by its author: kept as a neutral placeholder while replies exist. */
    deletedAt: ts("deleted_at"),
    /** Per-submission key from the composer: a resubmitted form returns the first comment instead of a duplicate. */
    clientKey: text("client_key"),
  },
  (t) => [
    index("comment_post_status_idx").on(t.postId, t.status),
    index("comment_status_idx").on(t.status, t.createdAt),
    uniqueIndex("comment_id_post_idx").on(t.id, t.postId),
    index("comment_parent_idx").on(t.parentId),
    uniqueIndex("comment_user_client_key_idx").on(t.userId, t.clientKey).where(sql`${t.clientKey} is not null`),
    foreignKey({ name: "comment_parent_same_post_fk", columns: [t.parentId, t.postId], foreignColumns: [t.id, t.postId] }).onDelete("cascade"),
  ],
);

/** One like per user per comment. */
export const commentLike = pgTable(
  "comment_like",
  {
    commentId: uuid("comment_id")
      .notNull()
      .references(() => comment.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "comment_like_pk", columns: [t.commentId, t.userId] }), index("comment_like_user_idx").on(t.userId)],
);

/** Reader reports (one per user per comment); resolved by a moderator's decision. */
export const commentReport = pgTable(
  "comment_report",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    commentId: uuid("comment_id")
      .notNull()
      .references(() => comment.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** spam | abuse | off-topic | other */
    reason: text("reason").notNull(),
    note: text("note").notNull().default(""),
    createdAt: ts("created_at").notNull().defaultNow(),
    resolvedAt: ts("resolved_at"),
    resolvedBy: text("resolved_by"),
    /** The moderation action that closed the report (approve = dismissed, hide, remove, purge). */
    resolution: text("resolution"),
  },
  (t) => [uniqueIndex("comment_report_user_idx").on(t.commentId, t.userId), index("comment_report_open_idx").on(t.resolvedAt, t.createdAt)],
);

/** Cal.com bookings from the webhook (migration 0024): one row per booking uid, updated by later events. */
export const calBooking = pgTable(
  "cal_booking",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    uid: text("uid").notNull(),
    /** booked | requested | rescheduled | cancelled | rejected */
    status: text("status").notNull(),
    title: text("title").notNull().default(""),
    eventType: text("event_type"),
    startTime: ts("start_time"),
    endTime: ts("end_time"),
    attendeeName: text("attendee_name"),
    attendeeEmail: text("attendee_email"),
    attendeeTimeZone: text("attendee_time_zone"),
    location: text("location"),
    notes: text("notes"),
    cancellationReason: text("cancellation_reason"),
    rescheduledFrom: text("rescheduled_from"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("cal_booking_uid_key").on(t.uid), index("cal_booking_start_idx").on(t.startTime)],
);

/**
 * Paid calls from /hire-me (Razorpay). One row per Razorpay order: created when the visitor starts checkout, marked
 * paid by the verified Checkout response or the webhook (whichever arrives first), failed by the webhook. Amounts are
 * in the smallest unit (paise / cents) and fixed on the server when the order is created. Migration 0026.
 */
export const hirePayment = pgTable(
  "hire_payment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: text("order_id").notNull(),
    paymentId: text("payment_id"),
    /** created | paid | failed | refunded */
    status: text("status").notNull().default("created"),
    minutes: integer("minutes").notNull(),
    amount: integer("amount").notNull(),
    /** INR | USD */
    currency: text("currency").notNull(),
    country: text("country"),
    name: text("name").notNull(),
    email: text("email").notNull(),
    topic: text("topic"),
    failureReason: text("failure_reason"),
    createdAt: ts("created_at").notNull().defaultNow(),
    paidAt: ts("paid_at"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("hire_payment_order_key").on(t.orderId), index("hire_payment_status_idx").on(t.status, t.createdAt)],
);

/**
 * Invoices sent to clients (lib/invoices.ts, docs/INVOICES.md). Amounts are integers in the currency's smallest unit,
 * quantities in hundredths and the tax rate in basis points (lib/invoice-math.ts). `number` is set the first time the
 * invoice is sent and never changes or is reused; `token` is the client's link (/invoice/<token>).
 */
export const invoice = pgTable(
  "invoice",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: text("number"),
    /** draft | sent | paid | void */
    status: text("status").notNull().default("draft"),
    token: text("token").notNull(),
    clientName: text("client_name").notNull(),
    clientEmail: text("client_email").notNull(),
    clientCompany: text("client_company"),
    clientAddress: text("client_address"),
    clientTaxId: text("client_tax_id"),
    currency: text("currency").notNull(),
    items: jsonb("items").$type<InvoiceItem[]>().notNull().default([]),
    subtotal: integer("subtotal").notNull().default(0),
    taxLabel: text("tax_label"),
    taxRateBp: integer("tax_rate_bp").notNull().default(0),
    taxAmount: integer("tax_amount").notNull().default(0),
    total: integer("total").notNull().default(0),
    notes: text("notes"),
    /** YYYY-MM-DD */
    issueDate: text("issue_date"),
    dueDate: text("due_date"),
    /** The business details as sent; null until then. */
    seller: jsonb("seller").$type<InvoiceSeller | null>(),
    paymentLinkId: text("payment_link_id"),
    paymentLinkUrl: text("payment_link_url"),
    /** created | cancelled | expired | paid */
    paymentLinkStatus: text("payment_link_status"),
    paymentId: text("payment_id"),
    /** razorpay | manual */
    paidVia: text("paid_via"),
    paymentNote: text("payment_note"),
    pdfKey: text("pdf_key"),
    /** The status the stored PDF shows. */
    pdfStatus: text("pdf_status"),
    emailedAt: ts("emailed_at"),
    sentAt: ts("sent_at"),
    paidAt: ts("paid_at"),
    voidedAt: ts("voided_at"),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("invoice_number_key").on(t.number),
    uniqueIndex("invoice_token_key").on(t.token),
    uniqueIndex("invoice_payment_link_key").on(t.paymentLinkId),
    index("invoice_status_idx").on(t.status, t.createdAt),
  ],
);

/** The last number handed out in each series ("INV-2026"). */
export const invoiceCounter = pgTable("invoice_counter", {
  series: text("series").primaryKey(),
  last: integer("last").notNull().default(0),
});

export const contactMessage = pgTable(
  "contact_message",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    subject: text("subject").notNull(),
    message: text("message").notNull(),
    /** new → read → archived */
    status: text("status").notNull().default("new"),
    createdAt: ts("created_at").notNull().defaultNow(),
    /** Hire me enquiries (migration 0023): consulting | freelance | speaking | mentoring | other; NULL = contact form. */
    kind: text("kind"),
    details: jsonb("details").$type<{ company?: string; budget?: string; timeline?: string } | null>(),
  },
  (t) => [index("contact_status_idx").on(t.status, t.createdAt)],
);

/**
 * Uploaded media. Bytes live in object storage at `storageKey`; this row holds metadata only.
 * New objects go to Cloudflare R2 under jithendar/www/media/{kind}/{yyyy}/{mm}/{id}.{ext};
 * rows created before R2 stay on the legacy S3 bucket until the migration tool copies them.
 * Public URLs are always /media/{id}/{filename}, so moving bytes never changes a reference.
 */
export const media = pgTable(
  "media",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    storageKey: text("storage_key").notNull().unique(),
    /** "r2" or "s3-legacy" (rows uploaded before the move to R2). Always set explicitly when inserting. */
    storageBackend: text("storage_backend").notNull().default("s3-legacy"),
    /** The S3 key the object was copied from (set by the R2 migration; used for rollback). */
    legacyKey: text("legacy_key"),
    /** images | videos | audio | documents */
    kind: text("kind").notNull().default("images"),
    /** public (served at /media/…) or private (staff only, short-lived signed links). */
    visibility: text("visibility").notNull().default("public"),
    /** pending (presigned upload not yet verified) or ready. */
    status: text("status").notNull().default("ready"),
    checksumSha256: text("checksum_sha256"),
    /** Folder context, e.g. posts/blog/my-post, pages/about, authors/jane, library. */
    context: text("context").notNull().default("library"),
    sizeBytes: integer("size_bytes").notNull(),
    /** Pixel size for images (null for audio and documents). */
    width: integer("width"),
    height: integer("height"),
    alt: text("alt").notNull().default(""),
    /** Attachment details (as in WordPress): a title for the library, a caption shown under the image, private notes. */
    title: text("title").notNull().default(""),
    caption: text("caption").notNull().default(""),
    description: text("description").notNull().default(""),
    /** Keywords for the library's search (the Visual crew's metadata agent writes them for generated images; editable). */
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    /**
     * Made by an image or video model (D-143): set when a generation is kept (lib/media-gen/service.ts) or the news desk
     * stores an AI cover. The site labels such images ("AI-generated", components/ContentImage.tsx) unless switched off.
     */
    aiGenerated: boolean("ai_generated").notNull().default(false),
    uploadedBy: text("uploaded_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("media_status_created_idx").on(t.status, t.createdAt)],
);

/**
 * Each generated image or video (lib/media-gen, D-112; Gemini before it). A result lives under the private tmp prefix
 * until its job keeps it (copied into the media library, `media_id`) or drops it (rejected by the reviewer, discarded,
 * expired). Since D-112 the prompt that made it is stored (`prompt`); rows from before hold only its SHA-256 and length.
 */
export const imageGeneration = pgTable(
  "image_generation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    model: text("model").notNull(),
    aspectRatio: text("aspect_ratio").notNull(),
    imageSize: text("image_size").notNull(),
    promptSha256: text("prompt_sha256").notNull(),
    promptChars: integer("prompt_chars").notNull(),
    /** running → succeeded → accepted | discarded | expired; or failed | cancelled */
    status: text("status").notNull(),
    errorCode: text("error_code"),
    tempKey: text("temp_key"),
    contentType: text("content_type"),
    sizeBytes: integer("size_bytes"),
    width: integer("width"),
    height: integer("height"),
    checksumSha256: text("checksum_sha256"),
    latencyMs: integer("latency_ms"),
    /** "image" (lib/image-generation.ts) or "video" (lib/video-generation.ts; imageSize then holds the resolution). */
    kind: text("kind").notNull().default("image"),
    /** Video only: the provider's long-running operation, polled until it is done. */
    operation: text("operation"),
    durationSeconds: integer("duration_seconds"),
    /** Video only, once accepted: r2 | cloudflare-stream | mux | bunny-stream, and the video's id at an external service. */
    destination: text("destination"),
    externalId: text("external_id"),
    mediaId: uuid("media_id").references(() => media.id, { onDelete: "set null" }),
    /** D-112: the job this result belongs to, which generation attempt and which of that attempt's images. */
    jobId: uuid("job_id").references((): AnyPgColumn => mediaGenerationJob.id, { onDelete: "cascade" }),
    attempt: integer("attempt"),
    variant: integer("variant"),
    prompt: text("prompt"),
    /** The Visual crew reviewer's verdict on this result (matches the brief, issues, score). */
    review: jsonb("review").$type<Record<string, unknown>>(),
    /** What the job wrote for it: filename, title, alt, caption, description, tags; and the generation parameters. */
    details: jsonb("details").$type<Record<string, unknown>>(),
    createdAt: ts("created_at").notNull().defaultNow(),
    completedAt: ts("completed_at"),
  },
  (t) => [
    index("image_generation_user_created_idx").on(t.userId, t.createdAt),
    index("image_generation_status_idx").on(t.status, t.createdAt),
    index("image_generation_job_idx").on(t.jobId, t.attempt, t.variant),
    index("image_generation_media_idx").on(t.mediaId),
  ],
);

/**
 * One image or video generation request (lib/media-gen/jobs.ts, D-112), run in the background by the SEO agent's
 * image_generation_flow / video_generation_flow (the Visual crew), or by this app's job queue without the agent.
 * pending → queued → running → reviewing → completed | failed | cancelled.
 */
export const mediaGenerationJob = pgTable(
  "media_generation_job",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    status: text("status").notNull().default("pending"),
    purpose: text("purpose").notNull().default("custom"),
    preset: text("preset"),
    title: text("title").notNull().default(""),
    /** What the person (or the flow's inputs) asked for, as written. */
    prompt: text("prompt").notNull(),
    /** The prompt sent to the model (the crew's, or the composed one), after the last attempt. */
    finalPrompt: text("final_prompt"),
    brief: jsonb("brief").$type<Record<string, unknown>>(),
    /** The validated parameters (size, count, quality, reference, controls...). Never a secret. */
    request: jsonb("request").$type<Record<string, unknown>>().notNull().default({}),
    postId: uuid("post_id").references(() => post.id, { onDelete: "set null" }),
    /** A static page the job is for (D-143), by slug (no foreign key: a renamed page keeps its old jobs' history). */
    pageSlug: text("page_slug"),
    /** What the brief starts from: prompt | title | summary | content (of postId or pageSlug). */
    source: text("source").notNull().default("prompt"),
    /** crew: the SEO agent's flow; direct: this app's job queue, the prompt as written. */
    mode: text("mode").notNull().default("crew"),
    flow: text("flow"),
    runId: text("run_id"),
    triggeredBy: text("triggered_by").notNull().default("manual"),
    step: text("step"),
    progress: integer("progress").notNull().default(0),
    message: text("message"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(1),
    /** How many times the job was handed to a runner (1 + restarts after a runner went away). */
    dispatches: integer("dispatches").notNull().default(0),
    requestedCount: integer("requested_count").notNull().default(1),
    outputCount: integer("output_count").notNull().default(0),
    /** { alias, model }: what LiteLLM was asked for and what it said is behind it. */
    backend: jsonb("backend").$type<Record<string, unknown>>(),
    /** { requests, images, seconds, costUsd }: backend requests and what LiteLLM said they cost, when it said. */
    usage: jsonb("usage").$type<Record<string, unknown>>().notNull().default({}),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    dedupeKey: text("dedupe_key"),
    retryOf: uuid("retry_of"),
    heartbeatAt: ts("heartbeat_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    completedAt: ts("completed_at"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("media_generation_job_active_dedupe").on(t.dedupeKey).where(sql`status in ('pending', 'queued', 'running', 'reviewing') and dedupe_key is not null`),
    index("media_generation_job_user_created_idx").on(t.userId, t.createdAt),
    index("media_generation_job_status_idx").on(t.status, t.updatedAt),
    index("media_generation_job_post_idx").on(t.postId, t.createdAt),
    index("media_generation_job_page_idx").on(t.pageSlug, t.createdAt),
  ],
);

/**
 * Site images stored in R2 (lib/site-images.ts): the files a site keeps under public/images/ and its content refers
 * to as /images/..., pushed through PUT /api/v1/images/<path> instead of being copied into the pod.
 */
export const siteImage = pgTable("site_image", {
  /** The path as pushed and as content refers to it, e.g. /images/aws-vpc/01.png. */
  path: text("path").primaryKey(),
  /** What pages request: the same path, or its .webp twin when a PNG was stored as lossless WebP. */
  servedPath: text("served_path").notNull().unique("site_image_served_path_unique"),
  storageKey: text("storage_key").notNull().unique("site_image_storage_key_unique"),
  /** Type and size of the stored object. */
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  /** Size and SHA-256 of the pushed file: a push tool skips files whose hash has not changed. */
  sourceBytes: integer("source_bytes").notNull(),
  sourceSha256: text("source_sha256").notNull(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  uploadedBy: text("uploaded_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** content/ post files already turned into posts (lib/bundled-posts.ts): never created twice. */
export const bundledImport = pgTable("bundled_import", {
  collection: text("collection").notNull(),
  slug: text("slug").notNull(),
  importedAt: ts("imported_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.collection, t.slug], name: "bundled_import_pk" })]);

export const apiKey = pgTable(
  "api_key",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** First characters of the key, shown in the admin so keys can be told apart. */
    prefix: text("prefix").notNull(),
    /** SHA-256 of the full key; the key itself is shown once and never stored. */
    hash: text("hash").notNull().unique(),
    scopes: text("scopes").array().notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastUsedAt: ts("last_used_at"),
    expiresAt: ts("expires_at"),
    revokedAt: ts("revoked_at"),
  },
  (t) => [index("api_key_user_idx").on(t.userId)],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: text("actor_id"),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    target: text("target"),
    detail: jsonb("detail"),
    /** Client IP and user agent of the request that caused the entry (when there was one). */
    ip: text("ip"),
    userAgent: text("user_agent"),
    /** info | notice | warning | critical (see lib/audit.ts). */
    severity: text("severity").notNull().default("info"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("audit_created_idx").on(t.createdAt),
    index("audit_action_created_idx").on(t.action, t.createdAt),
    index("audit_ip_created_idx").on(t.ip, t.createdAt),
    // KAN-180 (D-392, migration 0116): a Calendar item's timeline reads the actions on the item, its topics and drafts.
    index("audit_target_created_idx").on(t.target, t.createdAt).where(sql`${t.target} is not null`),
  ],
);

/**
 * Personal-data exports and erasures (lib/privacy, D-139, migration 0052). Never holds exported data: `result` has
 * counts only. `email` is cleared when an erasure for that address completes; `emailHash` (keyed HMAC) stays.
 */
export const privacyRequest = pgTable(
  "privacy_request",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** export | erase */
    kind: text("kind").$type<"export" | "erase">().notNull(),
    /** pending (an erasure waiting for its emailed link) | completed | cancelled | failed */
    status: text("status").$type<"pending" | "completed" | "cancelled" | "failed">().notNull(),
    /** The account, when there is one. No foreign key: the record outlives the account. */
    userId: text("user_id"),
    email: text("email"),
    emailHash: text("email_hash").notNull(),
    /** self (from Account settings) | admin (on the person's behalf) */
    requestedBy: text("requested_by").$type<"self" | "admin">().notNull(),
    actorId: text("actor_id"),
    actor: text("actor"),
    expiresAt: ts("expires_at"),
    result: jsonb("result").$type<Record<string, unknown>>().notNull().default({}),
    error: text("error"),
    createdAt: ts("created_at").notNull().defaultNow(),
    completedAt: ts("completed_at"),
  },
  (t) => [index("privacy_request_created_idx").on(t.createdAt), index("privacy_request_email_hash_idx").on(t.emailHash), index("privacy_request_user_idx").on(t.userId, t.kind, t.status)],
);


/** Editable categories. Built-in defaults are seeded at setup; slugs are permanent URL parts. */
export const category = pgTable("category", {
  slug: text("slug").primaryKey(),
  label: text("label").notNull(),
  intro: text("intro").notNull(),
  icon: text("icon").notNull().default("layers"),
  tone: text("tone").notNull().default("slate"),
  sort: integer("sort").notNull().default(100),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/**
 * Permanent redirects (old path → new path): recorded when a post, page or category slug changes, and managed in
 * Admin → Editorial → SEO tools → Redirects (D-122, lib/redirect-manager.ts). A `gone` row answers 410 Gone instead (to_path '').
 */
export const redirect = pgTable("redirect", {
  fromPath: text("from_path").primaryKey(),
  toPath: text("to_path").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  gone: boolean("gone").notNull().default(false),
  /** Requests answered by this row (counted by the proxy, written in batches: lib/redirects.ts). */
  hits: integer("hits").notNull().default(0),
  lastHitAt: ts("last_hit_at"),
  updatedAt: ts("updated_at"),
  /** Who added it in Admin → Redirects; null when a slug change recorded it. */
  createdBy: text("created_by"),
});

/** Short-lived previews of unsaved editor content (post or page), visible only to their creator or an admin. */
export const preview = pgTable(
  "preview",
  {
    token: text("token").primaryKey(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
  },
  (t) => [index("preview_expires_idx").on(t.expiresAt)],
);

/** Progress of a running backup operation, for the admin page (lib/backup/service.ts). */
export type BackupProgress = { seq?: number; phase?: string; message?: string; done?: number; total?: number; bytes?: number; percent?: number; at?: string };

/**
 * Every backup operation (D-108, migration 0044): backups (manual, scheduled, by a flow, before a restore),
 * verifications and restores. pending → running → completed | failed | cancelled.
 */
export const backupRun = pgTable(
  "backup_run",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    operation: text("operation").$type<"backup" | "verify" | "restore">().notNull().default("backup"),
    backupType: text("backup_type").$type<"full" | "database" | "prerestore" | "legacy">(),
    trigger: text("trigger").notNull(),
    status: text("status").$type<"pending" | "running" | "completed" | "failed" | "cancelled">().notNull(),
    filename: text("filename"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    sha256: text("sha256"),
    results: jsonb("results").$type<{ destination: string; ok: boolean; detail: string }[]>().notNull().default([]),
    progress: jsonb("progress").$type<BackupProgress>().notNull().default({}),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    error: text("error"),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    attempts: integer("attempts").notNull().default(0),
    requestedByRef: text("requested_by_ref"),
    startedAt: ts("started_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
    triggeredBy: text("triggered_by"),
  },
  (t) => [index("backup_run_started_idx").on(t.startedAt), index("backup_run_filename_idx").on(t.filename)],
);

/** Progress of a content export with media files (lib/content-export/jobs.ts), for the admin page. */
export type ContentExportProgress = { phase?: string; message?: string; done?: number; total?: number; bytes?: number; at?: string };

/**
 * Content exports that include media files (D-138, migration 0065): built by a background job into the media bucket
 * under jithendar/www/tmp/exports/, downloaded through a short-lived presigned link, deleted when they expire.
 * pending → running → completed | failed | cancelled; completed → expired once the archive is deleted. Exports without
 * media files are streamed to the browser and leave no row.
 */
export const contentExport = pgTable(
  "content_export",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    status: text("status").$type<"pending" | "running" | "completed" | "failed" | "cancelled" | "expired">().notNull().default("pending"),
    /** The validated export options (lib/content-export/format.ts exportOptions). */
    options: jsonb("options").$type<Record<string, unknown>>().notNull().default({}),
    progress: jsonb("progress").$type<ContentExportProgress>().notNull().default({}),
    /** The outcome: counts, warnings. */
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    objectKey: text("object_key"),
    filename: text("filename"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    error: text("error"),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    attempts: integer("attempts").notNull().default(0),
    /** The admin who asked (unlinked when the account is erased, docs/PRIVACY.md). */
    requestedById: text("requested_by_id").references(() => user.id, { onDelete: "set null" }),
    /** Their sign-in label at the time, as backup_run.triggered_by (an erasure replaces it with "erased user"). */
    requestedBy: text("requested_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
    /** When the archive is deleted and its link stops working. */
    expiresAt: ts("expires_at"),
  },
  (t) => [index("content_export_created_idx").on(t.createdAt)],
);

// --- Python practice (/python-practice; see docs/PYTHON_PRACTICE.md) --------------------------------------
// Users are the site's Better Auth users (no separate identity). Hidden test cases live in practice_test_case
// and are read only by lib/practice/evaluator.ts and the admin editor (tests/practice-boundaries.test.ts).

export type PracticeDifficultyMix = Partial<Record<"beginner" | "easy" | "medium" | "hard" | "expert", number>>;

/** Engineering roles (seeded from content/python-practice/roles.yaml, then edited in Admin → Python practice). */
export const practiceRole = pgTable("practice_role", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  icon: text("icon").notNull().default("code"),
  competencies: jsonb("competencies").$type<string[]>().notNull().default([]),
  learningPath: jsonb("learning_path").$type<string[]>().notNull().default([]),
  topics: text("topics").array().notNull().default(sql`'{}'::text[]`),
  difficultyMix: jsonb("difficulty_mix").$type<PracticeDifficultyMix>().notNull().default({}),
  scenarios: jsonb("scenarios").$type<string[]>().notNull().default([]),
  libraries: jsonb("libraries").$type<string[]>().notNull().default([]),
  sort: integer("sort").notNull().default(100),
  /** active | hidden */
  status: text("status").notNull().default("active"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const practiceTopic = pgTable("practice_topic", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull(),
  /** One of the dashboard's skill areas (lib/practice/types.ts SKILL_AREAS). */
  area: text("area").notNull(),
  description: text("description").notNull().default(""),
  sort: integer("sort").notNull().default(100),
});

export const practiceProblem = pgTable(
  "practice_problem",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    difficulty: text("difficulty").notNull(),
    roles: text("roles").array().notNull().default(sql`'{}'::text[]`),
    topics: text("topics").array().notNull().default(sql`'{}'::text[]`),
    /** draft | published | archived */
    status: text("status").notNull().default("draft"),
    /** The version users get; earlier versions stay for interpreting old submissions. */
    currentVersion: integer("current_version").notNull().default(1),
    estimatedMinutes: integer("estimated_minutes").notNull().default(15),
    /** seed (from the repository catalog; updated by later seeds) or admin (edited here; seeds never touch it). */
    source: text("source").notNull().default("admin"),
    seedHash: text("seed_hash"),
    dailyEligible: boolean("daily_eligible").notNull().default(true),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    publishedAt: ts("published_at"),
  },
  (t) => [index("practice_problem_status_idx").on(t.status, t.difficulty)],
);

export type PracticeSolution = {
  code: string;
  explanation: string;
  time: string;
  space: string;
  alternatives: string[];
  edgeCases: string[];
  production: string[];
  alternativeCode?: string[];
};
export type PracticeLimits = { perTestSeconds: number; totalSeconds: number; memoryMb: number };

/** Immutable content of one problem version (statement, starter, hints, solution, grading settings). */
export const practiceProblemVersion = pgTable(
  "practice_problem_version",
  {
    problemId: uuid("problem_id")
      .notNull()
      .references(() => practiceProblem.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    entrypoint: text("entrypoint").notNull(),
    starterCode: text("starter_code").notNull(),
    /** Helper code (fakes, harness) run before the submission inside the sandbox. Shown to users. */
    prelude: text("prelude").notNull().default(""),
    /** exact | unordered | float */
    comparator: text("comparator").notNull().default("exact"),
    tolerance: jsonb("tolerance").$type<number>().notNull().default(1e-6),
    constraints: jsonb("constraints").$type<string[]>().notNull().default([]),
    io: jsonb("io").$type<{ input?: string; output?: string }>().notNull().default({}),
    hints: jsonb("hints").$type<string[]>().notNull().default([]),
    solution: jsonb("solution").$type<PracticeSolution>().notNull(),
    limits: jsonb("limits").$type<PracticeLimits>().notNull(),
    contentHash: text("content_hash").notNull(),
    note: text("note").notNull().default(""),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "practice_problem_version_pk", columns: [t.problemId, t.version] })],
);

/** Test cases per problem version. Expected outputs and every hidden case are evaluator-only. */
export const practiceTestCase = pgTable(
  "practice_test_case",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    problemId: uuid("problem_id").notNull(),
    version: integer("version").notNull(),
    ordinal: integer("ordinal").notNull(),
    /** public | hidden */
    visibility: text("visibility").notNull(),
    isExample: boolean("is_example").notNull().default(false),
    label: text("label").notNull().default(""),
    explanation: text("explanation").notNull().default(""),
    args: jsonb("args").$type<unknown[]>().notNull().default([]),
    kwargs: jsonb("kwargs").$type<Record<string, unknown>>().notNull().default({}),
    expected: jsonb("expected"),
  },
  (t) => [
    index("practice_test_case_problem_idx").on(t.problemId, t.version, t.ordinal),
    foreignKey({ name: "practice_test_case_version_fk", columns: [t.problemId, t.version], foreignColumns: [practiceProblemVersion.problemId, practiceProblemVersion.version] }).onDelete("cascade"),
  ],
);

/** Per-user practice settings and verified aggregates (XP and streaks are written by the server only). */
export const practiceProfile = pgTable("practice_profile", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  roles: text("roles").array().notNull().default(sql`'{}'::text[]`),
  leaderboardOptIn: boolean("leaderboard_opt_in").notNull().default(false),
  publicName: text("public_name"),
  xp: integer("xp").notNull().default(0),
  currentStreak: integer("current_streak").notNull().default(0),
  longestStreak: integer("longest_streak").notNull().default(0),
  lastActiveDay: text("last_active_day"),
  preferences: jsonb("preferences").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export type PracticeSessionConfig = {
  roles: string[];
  difficulties: string[];
  topics: string[];
  count: number;
  durationMinutes: number | null;
  includeFailed: boolean;
  excludeSolved: boolean;
};

export const practiceSession = pgTable(
  "practice_session",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** guided | timed | mock | adaptive | daily */
    mode: text("mode").notNull(),
    config: jsonb("config").$type<PracticeSessionConfig>().notNull(),
    /** active | completed | expired | abandoned */
    status: text("status").notNull().default("active"),
    currentIndex: integer("current_index").notNull().default(0),
    startedAt: ts("started_at").notNull().defaultNow(),
    /** Server-side deadline (timed and mock sessions). Refreshing or reconnecting cannot move it. */
    deadlineAt: ts("deadline_at"),
    completedAt: ts("completed_at"),
    score: jsonb("score").$type<Record<string, unknown> | null>(),
    /** Why the problems were chosen (adaptive mode). */
    rationale: jsonb("rationale").$type<string[]>().notNull().default([]),
  },
  (t) => [index("practice_session_user_idx").on(t.userId, t.startedAt), index("practice_session_status_idx").on(t.status, t.deadlineAt)],
);

export const practiceSessionItem = pgTable(
  "practice_session_item",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => practiceSession.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    problemId: uuid("problem_id")
      .notNull()
      .references(() => practiceProblem.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    /** pending | submitted | skipped */
    status: text("status").notNull().default("pending"),
    hintsUsed: integer("hints_used").notNull().default(0),
    solutionRevealed: boolean("solution_revealed").notNull().default(false),
    bestSubmissionId: uuid("best_submission_id"),
    passed: integer("passed").notNull().default(0),
    total: integer("total").notNull().default(0),
    score: integer("score").notNull().default(0),
    feedback: jsonb("feedback").$type<Record<string, unknown> | null>(),
  },
  (t) => [primaryKey({ name: "practice_session_item_pk", columns: [t.sessionId, t.position] })],
);

export type PracticeTestResult = {
  /** Position among the tests of this run (public tests carry their ordinal; hidden tests are only counted). */
  index: number;
  visibility: "public" | "hidden";
  status: "passed" | "failed" | "error" | "timeout" | "memory" | "skipped";
  args?: unknown[];
  kwargs?: Record<string, unknown>;
  expected?: unknown;
  actual?: unknown;
  actualRepr?: string;
  stdout?: string;
  error?: { type: string; message: string; traceback?: string };
  ms?: number;
  /** A custom input the user added on Run (no expected value). */
  custom?: boolean;
};

export const practiceSubmission = pgTable(
  "practice_submission",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    problemId: uuid("problem_id")
      .notNull()
      .references(() => practiceProblem.id, { onDelete: "cascade" }),
    problemVersion: integer("problem_version").notNull(),
    sessionId: uuid("session_id").references(() => practiceSession.id, { onDelete: "set null" }),
    /** run (public tests) | submit (public + hidden, graded) */
    kind: text("kind").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    code: text("code").notNull(),
    codeSha256: text("code_sha256").notNull(),
    runtime: text("runtime").notNull(),
    /** queued | running | completed | error */
    status: text("status").notNull().default("queued"),
    /** accepted | wrong_answer | runtime_error | timeout | memory | syntax_error | missing_entrypoint | infrastructure_error | cancelled */
    verdict: text("verdict"),
    passed: integer("passed").notNull().default(0),
    total: integer("total").notNull().default(0),
    /** User-visible results: details for public tests only; hidden tests are pass/fail. */
    results: jsonb("results").$type<PracticeTestResult[]>().notNull().default([]),
    loadError: jsonb("load_error").$type<{ type: string; message: string; line?: number; offset?: number } | null>(),
    maxMs: jsonb("max_ms").$type<number | null>(),
    maxMemoryKb: integer("max_memory_kb"),
    pythonVersion: text("python_version"),
    hintsUsed: integer("hints_used").notNull().default(0),
    solutionRevealed: boolean("solution_revealed").notNull().default(false),
    /** Accepted without having revealed the solution (hints allowed, recorded separately). */
    independent: boolean("independent").notNull().default(false),
    score: integer("score"),
    createdAt: ts("created_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
  },
  (t) => [
    uniqueIndex("practice_submission_idem_idx").on(t.userId, t.idempotencyKey),
    index("practice_submission_user_idx").on(t.userId, t.createdAt),
    index("practice_submission_problem_idx").on(t.problemId, t.createdAt),
    index("practice_submission_session_idx").on(t.sessionId),
    index("practice_submission_pending_idx").on(t.status, t.createdAt).where(sql`${t.status} in ('queued', 'running')`),
  ],
);

/** The executor job behind a submission (operations view: queue times, retries, infrastructure errors). */
export const practiceExecutionJob = pgTable(
  "practice_execution_job",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    submissionId: uuid("submission_id")
      .notNull()
      .unique()
      .references(() => practiceSubmission.id, { onDelete: "cascade" }),
    executorJobId: text("executor_job_id"),
    status: text("status").notNull().default("queued"),
    error: text("error"),
    queuedAt: ts("queued_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
  },
  (t) => [index("practice_execution_job_status_idx").on(t.status, t.queuedAt)],
);

export const practiceProgress = pgTable(
  "practice_progress",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    problemId: uuid("problem_id")
      .notNull()
      .references(() => practiceProblem.id, { onDelete: "cascade" }),
    /** attempted | solved (independently) | solved_assisted (accepted after revealing the solution) */
    status: text("status").notNull().default("attempted"),
    runs: integer("runs").notNull().default(0),
    submits: integer("submits").notNull().default(0),
    hintsUsed: integer("hints_used").notNull().default(0),
    solutionRevealedAt: ts("solution_revealed_at"),
    firstAttemptAt: ts("first_attempt_at").notNull().defaultNow(),
    solvedAt: ts("solved_at"),
    independentSolvedAt: ts("independent_solved_at"),
    /** Time from the first attempt to the first accepted submit (ms). */
    solveMs: bigint("solve_ms", { mode: "number" }),
    bestMs: jsonb("best_ms").$type<number | null>(),
    lastSubmissionId: uuid("last_submission_id"),
    draftCode: text("draft_code"),
    draftSavedAt: ts("draft_saved_at"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "practice_progress_pk", columns: [t.userId, t.problemId] }), index("practice_progress_problem_idx").on(t.problemId)],
);

export const practiceSkill = pgTable(
  "practice_skill",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    topic: text("topic").notNull(),
    attempts: integer("attempts").notNull().default(0),
    passes: integer("passes").notNull().default(0),
    independentPasses: integer("independent_passes").notNull().default(0),
    failures: integer("failures").notNull().default(0),
    lastAt: ts("last_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "practice_skill_pk", columns: [t.userId, t.topic] })],
);

export const practiceBookmark = pgTable(
  "practice_bookmark",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    problemId: uuid("problem_id")
      .notNull()
      .references(() => practiceProblem.id, { onDelete: "cascade" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "practice_bookmark_pk", columns: [t.userId, t.problemId] })],
);

export const practiceNote = pgTable(
  "practice_note",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    problemId: uuid("problem_id")
      .notNull()
      .references(() => practiceProblem.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "practice_note_pk", columns: [t.userId, t.problemId] })],
);

export const practiceAchievement = pgTable(
  "practice_achievement",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    badge: text("badge").notNull(),
    earnedAt: ts("earned_at").notNull().defaultNow(),
    /** The activity event that completed the requirement. */
    eventId: uuid("event_id"),
  },
  (t) => [primaryKey({ name: "practice_achievement_pk", columns: [t.userId, t.badge] })],
);

/** One curated problem per day (Asia/Kolkata calendar day, YYYY-MM-DD). */
export const practiceDailyChallenge = pgTable("practice_daily_challenge", {
  day: text("day").primaryKey(),
  problemId: uuid("problem_id")
    .notNull()
    .references(() => practiceProblem.id, { onDelete: "cascade" }),
  /** auto, or the admin's user id */
  chosenBy: text("chosen_by").notNull().default("auto"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** Append-only record of what users did (the source for streaks, achievements, dashboards and exports). */
export const practiceActivityEvent = pgTable(
  "practice_activity_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    problemId: uuid("problem_id"),
    sessionId: uuid("session_id"),
    submissionId: uuid("submission_id"),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("practice_event_user_idx").on(t.userId, t.createdAt), index("practice_event_type_idx").on(t.type, t.createdAt)],
);

/** AI tutor calls: tokens, cost and outcome (prompts and answers are not stored). */
export const practiceAiUsage = pgTable(
  "practice_ai_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    feature: text("feature").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    problemId: uuid("problem_id"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    /** What LiteLLM charged for the call (x-litellm-response-cost), in millionths of a US dollar; 0 when it did not say. */
    costMicroUsd: bigint("cost_micro_usd", { mode: "number" }).notNull().default(0),
    latencyMs: integer("latency_ms").notNull().default(0),
    /** ok | error | quota | disabled */
    status: text("status").notNull(),
    errorCode: text("error_code"),
    requestId: text("request_id").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("practice_ai_usage_user_idx").on(t.userId, t.createdAt), index("practice_ai_usage_created_idx").on(t.createdAt)],
);

/**
 * AI alt text for the media library (D-132, lib/media-gen/alt-text.ts): one "Suggest alt text for all images missing
 * it" run, worked through in batches by the job queue (kind media_alt_text). queued → running → done | failed |
 * cancelled; at most one queued or running at a time. The cursor is the last image looked at (images go in id order).
 */
export const mediaAltRun = pgTable(
  "media_alt_run",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    status: text("status").notNull().default("queued"),
    /** Images missing alt text when the run started (public, ready, no suggestion waiting). */
    total: integer("total").notNull().default(0),
    processed: integer("processed").notNull().default(0),
    suggested: integer("suggested").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    /** What LiteLLM charged for the run's calls, in millionths of a US dollar. */
    costMicroUsd: bigint("cost_micro_usd", { mode: "number" }).notNull().default(0),
    model: text("model"),
    error: text("error"),
    cursorId: uuid("cursor_id"),
    startedBy: text("started_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("media_alt_run_one_active").on(sql`(status in ('queued', 'running'))`).where(sql`status in ('queued', 'running')`),
    index("media_alt_run_created_idx").on(t.createdAt),
  ],
);

/**
 * The alt text review queue (D-132): a suggestion a vision model wrote for an image. Nothing is written to the image
 * until a person accepts it (pending → accepted | rejected); at most one pending suggestion per image.
 */
export const mediaAltSuggestion = pgTable(
  "media_alt_suggestion",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => media.id, { onDelete: "cascade" }),
    suggestion: text("suggestion").notNull(),
    /** What the reviewer should check: people_visible, may_name_person, trimmed. */
    flags: jsonb("flags").$type<string[]>().notNull().default([]),
    status: text("status").notNull().default("pending"),
    /** single (the image's Suggest alt text button) or bulk (a media_alt_run). */
    source: text("source").notNull().default("single"),
    runId: uuid("run_id").references(() => mediaAltRun.id, { onDelete: "set null" }),
    /** The model that answered (LiteLLM's x-litellm-model-name), else the alias. */
    model: text("model").notNull(),
    costMicroUsd: bigint("cost_micro_usd", { mode: "number" }),
    /** The alt text saved on the image when the suggestion was accepted (as the reviewer edited it). */
    finalAlt: text("final_alt"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    decidedBy: text("decided_by").references(() => user.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
  },
  (t) => [
    uniqueIndex("media_alt_suggestion_one_pending").on(t.mediaId).where(sql`status = 'pending'`),
    index("media_alt_suggestion_status_idx").on(t.status, t.createdAt),
    index("media_alt_suggestion_media_idx").on(t.mediaId, t.createdAt),
  ],
);

// --- Newsletter and browser notifications (D-187, migration 0084) ---------------------------------------------------

/**
 * One browser that asked to be notified of new posts (Web Push, RFC 8030/8291/8292). Anonymous: no account, no email,
 * no IP. The endpoint is the push service's address for that browser; p256dh and auth are the browser's public key and
 * auth secret that every message is encrypted to. A row is removed when the reader turns notifications off, or when the
 * push service answers 404 or 410 (the browser dropped the subscription).
 */
export const pushSubscription = pgTable("push_subscription", {
  id: uuid("id").primaryKey().defaultRandom(),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  lastSuccessAt: ts("last_success_at"),
  /** Failed deliveries in a row (5xx, timeouts); reset by a success. Removed after 10. */
  failures: integer("failures").notNull().default(0),
});

/**
 * A post that went live and was announced (or skipped) once: the newsletter campaign and the browser notification.
 * The primary key makes "the first time a post goes live" happen once across replicas and retries; a post that is
 * unpublished and published again is never announced twice.
 */
export const postAnnouncement = pgTable("post_announcement", {
  postId: uuid("post_id")
    .primaryKey()
    .references(() => post.id, { onDelete: "cascade" }),
  createdAt: ts("created_at").notNull().defaultNow(),
  /** pending → done (each channel's own outcome below), or skipped (both channels off when it went live). */
  status: text("status").notNull().default("pending"),
  /** Mailchimp: off | draft | sent | failed, the campaign id (web id for the Mailchimp link) and the error. */
  emailStatus: text("email_status"),
  emailCampaignId: text("email_campaign_id"),
  emailWebId: text("email_web_id"),
  emailError: text("email_error"),
  /** Browser notifications: off | sent | failed, with counts (never endpoints). */
  pushStatus: text("push_status"),
  pushSent: integer("push_sent").notNull().default(0),
  pushRemoved: integer("push_removed").notNull().default(0),
  pushFailed: integer("push_failed").notNull().default(0),
  doneAt: ts("done_at"),
});

/**
 * The MOKS Lab runner on the linux-lab VPS (KAN-190, D-404, docs/engineering/lab-runner-protocol.md). One row per
 * registered name; at most one row is not "unregistered". The runner's credential is shown once at registration and
 * only its SHA-256 hash is kept. Capabilities and host facts are the runner's own claims, recorded as sent.
 */
export const labRunner = pgTable(
  "lab_runner",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull().unique(),
    /** active | paused | unregistered */
    status: text("status").notNull().default("active"),
    credentialHash: text("credential_hash").notNull().unique(),
    /** First characters of the credential, to tell credentials apart in logs and the admin page. */
    credentialPrefix: text("credential_prefix").notNull(),
    version: text("version").notNull().default(""),
    capabilities: jsonb("capabilities").notNull().default([]),
    host: jsonb("host").notNull().default({}),
    /** The enrolment key's owner. */
    registeredBy: text("registered_by").references(() => user.id, { onDelete: "set null" }),
    registeredAt: ts("registered_at").notNull().defaultNow(),
    lastHeartbeatAt: ts("last_heartbeat_at"),
    unregisteredAt: ts("unregistered_at"),
  },
  (t) => [uniqueIndex("lab_runner_one_registered").on(sql`(true)`).where(sql`${t.status} <> 'unregistered'`)],
);

/**
 * Lab execution targets (KAN-192, KAN-203, D-406, migration 0119). `linux-lab`, the dedicated K3s worker, is the only
 * target that can be enabled (a CHECK in the migration). `selector` is shown and validated against the fixed policy;
 * the Lab Manager never reads it (placement is code). `credential_ref` is an opaque reference, never a secret, and is
 * not shown in the admin. `health` and `capabilities` come from Kubernetes discovery and probes, never from the host.
 */
export const labTarget = pgTable("lab_target", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** linux | windows (windows: recorded only, unsupported) */
  os: text("os").notNull().default("linux"),
  /** kubernetes-node | external (external: recorded only, unsupported) */
  connection: text("connection").notNull().default("kubernetes-node"),
  selector: jsonb("selector").$type<Record<string, string>>().notNull().default({}),
  hostname: text("hostname"),
  credentialRef: text("credential_ref"),
  capabilities: jsonb("capabilities").$type<{ id: string; ok: boolean; detail: string }[]>().notNull().default([]),
  concurrency: integer("concurrency").notNull().default(2),
  timeoutSeconds: integer("timeout_seconds").notNull().default(1800),
  enabled: boolean("enabled").notNull().default(false),
  maintenance: boolean("maintenance").notNull().default(false),
  /** unknown | ready | not_ready | cordoned | absent | misconfigured | unsupported */
  health: text("health").notNull().default("unknown"),
  healthDetail: jsonb("health_detail").$type<Record<string, unknown>>().notNull().default({}),
  healthCheckedAt: ts("health_checked_at"),
  /** The 0118 runner row this target was reconciled from, if any (history; no foreign key, lab_runner is not backed up). */
  legacyRunnerId: uuid("legacy_runner_id"),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/**
 * Signed Lab evidence v3 (KAN-195, D-408, migration 0120): one row per Lab run the CMS checked. `accepted` rows carry
 * the CMS countersignature (`cms_sig`) over the envelope's sha256 and subject; the reader's "signed" level needs one.
 * `rejected` rows keep the reason for the admin Lab page. At most one accepted row per Job attempt (replay guard).
 */
export const labSignedEvidence = pgTable(
  "lab_signed_evidence",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    articleId: text("article_id"),
    revisionId: text("revision_id"),
    jobUid: text("job_uid").notNull(),
    attempt: integer("attempt").notNull(),
    target: text("target").notNull(),
    mode: text("mode").notNull(),
    /** container | kubernetes | gui | emulation | live-read */
    kind: text("kind").notNull(),
    /** accepted | rejected */
    status: text("status").notNull(),
    reason: text("reason"),
    envelope: jsonb("envelope").notNull(),
    envelopeSha256: text("envelope_sha256").notNull(),
    /** [{ sha256, mediaId }]: the R2 captures (media rows in seo/captures) the envelope's media checksums point to. */
    media: jsonb("media").notNull().default([]),
    cmsSig: text("cms_sig"),
    signedAt: ts("signed_at"),
    expiresAt: ts("expires_at"),
    countersignedAt: ts("countersigned_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("lab_signed_evidence_one_accepted_run").on(t.jobUid, t.attempt).where(sql`${t.status} = 'accepted'`),
    index("lab_signed_evidence_article").on(t.articleId, t.createdAt),
    index("lab_signed_evidence_created").on(t.createdAt),
  ],
);

/**
 * Cloud sandbox accounts for the Lab (KAN-208, D-413, migration 0124). No secret is stored: the provider, the account's
 * public id (`account_ref`, 12 digits for AWS), the regions and tenant (`scope`) it serves, and the reference of the
 * trust policy the credential broker assumes (`trust_ref`, an IAM role ARN). Only an approved AWS sandbox account can be
 * enabled (CHECKs in the migration); Azure and GCP are recorded as unsupported. One registration per real account.
 */
export const labCloudAccount = pgTable(
  "lab_cloud_account",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** aws | azure | gcp (azure, gcp: recorded only, unsupported) */
    provider: text("provider").notNull(),
    accountRef: text("account_ref").notNull(),
    regions: jsonb("regions").$type<string[]>().notNull().default([]),
    /** The tenant the account serves; an experiment of another tenant is refused. */
    scope: text("scope").notNull(),
    trustRef: text("trust_ref"),
    /** pending | enabled | disabled | revoked */
    status: text("status").notNull().default("pending"),
    isSandbox: boolean("is_sandbox").notNull().default(true),
    approvedBy: text("approved_by"),
    approvedAt: ts("approved_at"),
    /** unknown | ok | trust_missing | identity_mismatch | production_account | unsupported | error */
    connectionStatus: text("connection_status").notNull().default("unknown"),
    connectionDetail: jsonb("connection_detail").$type<Record<string, unknown>>().notNull().default({}),
    lastCheckedAt: ts("last_checked_at"),
    revokedBy: text("revoked_by"),
    revokedAt: ts("revoked_at"),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedBy: text("updated_by"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    /** Set when cleanup was refused (permission denied) or by an admin (D-415): no new session or apply until lifted. */
    quarantinedAt: ts("quarantined_at"),
    quarantineReason: text("quarantine_reason"),
  },
  (t) => [uniqueIndex("lab_cloud_account_one_registration").on(t.provider, t.accountRef)],
);

/** Sessions the broker issued (KAN-208, D-413): which experiment, account and region, until when. Never credentials. */
export const labCloudSession = pgTable(
  "lab_cloud_session",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => labCloudAccount.id, { onDelete: "restrict" }),
    experimentId: text("experiment_id").notNull(),
    tenant: text("tenant").notNull(),
    sessionName: text("session_name").notNull(),
    region: text("region").notNull(),
    issuedAt: ts("issued_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    revokedAt: ts("revoked_at"),
    revokedBy: text("revoked_by"),
  },
  (t) => [index("lab_cloud_session_experiment").on(t.experimentId, t.issuedAt), index("lab_cloud_session_account").on(t.accountId, t.issuedAt)],
);

/** Experiments refused new cloud sessions (KAN-208, D-413). */
export const labCloudRevocation = pgTable("lab_cloud_revocation", {
  experimentId: text("experiment_id").primaryKey(),
  reason: text("reason").notNull(),
  revokedBy: text("revoked_by").notNull(),
  revokedAt: ts("revoked_at").notNull().defaultNow(),
});

/**
 * Approvals of Lab infrastructure plans (KAN-209, D-414, migration 0125). One row binds a plan digest, a source digest,
 * an account, a region, an experiment, the policy version and the limits to one decision; the author cannot approve it
 * and an approval lasts at most 24 hours (CHECKs). No raw plan: a sanitised diff and the policy's reasons only.
 */
export const labInfraApproval = pgTable(
  "lab_infra_approval",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => labCloudAccount.id, { onDelete: "restrict" }),
    region: text("region").notNull(),
    experimentId: text("experiment_id").notNull(),
    sourceDigest: text("source_digest").notNull(),
    planDigest: text("plan_digest").notNull(),
    policyVersion: text("policy_version").notNull(),
    limits: jsonb("limits").$type<Record<string, unknown>>().notNull().default({}),
    publicRoutes: jsonb("public_routes").$type<string[]>().notNull().default([]),
    /** { decision, reasons } from the evaluator when the plan was submitted. */
    decision: jsonb("decision").$type<Record<string, unknown>>().notNull().default({}),
    diff: jsonb("diff").$type<unknown[]>().notNull().default([]),
    /** pending | denied | approved | invalidated | applied */
    status: text("status").notNull().default("pending"),
    authoredBy: text("authored_by").notNull(),
    approvedBy: text("approved_by"),
    approvedAt: ts("approved_at"),
    expiresAt: ts("expires_at"),
    invalidatedAt: ts("invalidated_at"),
    invalidatedReason: text("invalidated_reason"),
    appliedAt: ts("applied_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("lab_infra_approval_one_open").on(t.experimentId, t.planDigest).where(sql`${t.status} in ('pending', 'approved')`),
    index("lab_infra_approval_created").on(t.createdAt),
    index("lab_infra_approval_account").on(t.accountId, t.status),
  ],
);

/**
 * KAN-210 (D-415, migration 0126): cloud spend control, the append-only Lab cloud audit trail and the inventory of
 * Lab-owned resources. Amounts are numeric(12, 4) US dollars (read as strings; src/lib/lab-cloud/spend.ts converts).
 */
export const labCloudBudget = pgTable("lab_cloud_budget", {
  tenant: text("tenant").primaryKey(),
  experimentUsd: numeric("experiment_usd", { precision: 12, scale: 4 }).notNull(),
  dailyUsd: numeric("daily_usd", { precision: 12, scale: 4 }).notNull(),
  monthlyUsd: numeric("monthly_usd", { precision: 12, scale: 4 }).notNull(),
  updatedBy: text("updated_by"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const labCloudReservation = pgTable(
  "lab_cloud_reservation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    experimentId: text("experiment_id").notNull(),
    tenant: text("tenant").notNull(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => labCloudAccount.id, { onDelete: "restrict" }),
    approvalId: uuid("approval_id").references(() => labInfraApproval.id, { onDelete: "set null" }),
    /** null: no estimate, the reservation waits for review. */
    estimateUsd: numeric("estimate_usd", { precision: 12, scale: 4 }),
    chargedUsd: numeric("charged_usd", { precision: 12, scale: 4 }).notNull().default("0"),
    /** reserved | needs_review | refused | stopped | released */
    status: text("status").notNull(),
    reason: text("reason"),
    maxResources: integer("max_resources").notNull(),
    maxInvocations: integer("max_invocations").notNull(),
    maxRuntimeSeconds: integer("max_runtime_seconds").notNull(),
    invocations: integer("invocations").notNull().default(0),
    runtimeSeconds: integer("runtime_seconds").notNull().default(0),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    decidedBy: text("decided_by"),
    endedAt: ts("ended_at"),
  },
  (t) => [uniqueIndex("lab_cloud_reservation_one_per_experiment").on(t.experimentId), index("lab_cloud_reservation_tenant_created").on(t.tenant, t.createdAt)],
);

export const labCloudCharge = pgTable(
  "lab_cloud_charge",
  {
    billingLineId: text("billing_line_id").primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => labCloudAccount.id, { onDelete: "restrict" }),
    tenant: text("tenant").notNull(),
    experimentId: text("experiment_id"),
    amountUsd: numeric("amount_usd", { precision: 12, scale: 4 }).notNull(),
    usageDate: date("usage_date", { mode: "string" }).notNull(),
    recordedAt: ts("recorded_at").notNull().defaultNow(),
  },
  (t) => [index("lab_cloud_charge_experiment").on(t.experimentId)],
);

export const labCloudResource = pgTable(
  "lab_cloud_resource",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => labCloudAccount.id, { onDelete: "restrict" }),
    providerId: text("provider_id").notNull(),
    type: text("type").notNull(),
    region: text("region").notNull(),
    experimentId: text("experiment_id"),
    tags: jsonb("tags").$type<Record<string, string>>().notNull().default({}),
    /** verified | partial (resources without the Lab's owner tag are never recorded) */
    ownership: text("ownership").notNull(),
    expiresAt: ts("expires_at"),
    /** active | quarantined | unknown | delete_failed | deleted | gone */
    state: text("state").notNull(),
    /** apply (recorded when the Lab applied it) | rebuilt (found by its tags) */
    source: text("source").notNull(),
    note: text("note"),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    deletedAt: ts("deleted_at"),
  },
  (t) => [uniqueIndex("lab_cloud_resource_one_per_id").on(t.accountId, t.providerId)],
);

/** Append-only (trigger lab_cloud_audit_immutable): UPDATE, DELETE and TRUNCATE are refused, except an erasure of the actor. */
export const labCloudAudit = pgTable(
  "lab_cloud_audit",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedByDefaultAsIdentity(),
    at: ts("at").notNull().defaultNow(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    target: text("target"),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [index("lab_cloud_audit_at").on(t.at)],
);

/**
 * The Lab's execution history (KAN-218, D-423, migration 0132): one sanitised outcome per recipe run attempt, with the
 * digests that make runs comparable. Append-only; kept when suggestions and evidence reuse are switched off.
 */
export const labExecutionOutcome = pgTable(
  "lab_execution_outcome",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: text("run_id").notNull(),
    attempt: integer("attempt").notNull().default(1),
    /** The site the run was for (its origin host): evidence is never reused across sites. */
    site: text("site").notNull(),
    recipeId: text("recipe_id").notNull(),
    recipeVersion: integer("recipe_version").notNull(),
    recipeDigest: text("recipe_digest").notNull(),
    /** target/mode/kind, for example linux-lab/sandbox/container */
    environment: text("environment").notNull(),
    toolchainDigest: text("toolchain_digest").notNull(),
    inputDigest: text("input_digest").notNull(),
    commandDigest: text("command_digest"),
    /** passed | failed | error | timeout | environment_unavailable | refused | paused | inconclusive */
    outcome: text("outcome").notNull(),
    /** null for a pass; else `<category>[:<detail>]`, for example exit:1:version or timeout:screenshot */
    failureClass: text("failure_class"),
    detail: text("detail").notNull().default(""),
    inputs: jsonb("inputs").$type<Record<string, unknown>>().notNull().default({}),
    inputsRedacted: boolean("inputs_redacted").notNull().default(false),
    subject: text("subject"),
    evidenceId: uuid("evidence_id"),
    /** clean | quarantined */
    session: text("session").notNull().default("clean"),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
    recordedAt: ts("recorded_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("lab_execution_outcome_one_attempt").on(t.runId, t.attempt),
    index("lab_execution_outcome_recipe").on(t.recipeId, t.recipeVersion, t.recordedAt),
    index("lab_execution_outcome_recorded").on(t.recordedAt),
  ],
);

/**
 * Recipe improvement proposals drafted from the execution history (KAN-218, D-423, migration 0132). Only draft,
 * reviewed or rejected: nothing here promotes or edits a recipe; a reviewed proposal becomes a pull request a person
 * writes. Each is linked to the failing runs it is about (`outcome_ids`) and carries a reproducer and the tests to add.
 */
export const labRecipeProposal = pgTable(
  "lab_recipe_proposal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    problemKey: text("problem_key").notNull(),
    recipeId: text("recipe_id").notNull(),
    recipeVersion: integer("recipe_version").notNull(),
    recipeDigest: text("recipe_digest").notNull(),
    /** deterministic | transient */
    kind: text("kind").notNull(),
    failureClass: text("failure_class").notNull(),
    title: text("title").notNull(),
    rationale: text("rationale").notNull(),
    change: jsonb("change").$type<Record<string, unknown>>().notNull().default({}),
    reproducer: jsonb("reproducer").$type<Record<string, unknown>>().notNull().default({}),
    tests: jsonb("tests").$type<string[]>().notNull().default([]),
    outcomeIds: jsonb("outcome_ids").$type<string[]>().notNull().default([]),
    stats: jsonb("stats").$type<Record<string, unknown>>().notNull().default({}),
    /** draft | reviewed | rejected */
    status: text("status").notNull().default("draft"),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    reviewedBy: text("reviewed_by"),
    reviewedAt: ts("reviewed_at"),
    reviewNote: text("review_note"),
  },
  (t) => [
    uniqueIndex("lab_recipe_proposal_one_draft").on(t.problemKey).where(sql`${t.status} = 'draft'`),
    index("lab_recipe_proposal_created").on(t.createdAt),
  ],
);

/**
 * Approval-gated search engine submissions (KAN-221, D-426, migration 0135). One row per URL, provider and content
 * revision; a row is sent only after an admin approved it (`approved_by`, `approved_at`; CHECK in the migration). A
 * provider's acceptance makes the row `submitted`, never "indexed": indexing state lives in `seoIndexingStatus`.
 */
export const seoIndexingSubmission = pgTable(
  "seo_indexing_submission",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    url: text("url").notNull(),
    path: text("path").notNull(),
    /** indexnow | bing */
    provider: text("provider").notNull(),
    /** The content revision the request is for (an article's version, or the day for other pages): dedupe key part. */
    revision: text("revision").notNull(),
    articleId: uuid("article_id").references(() => post.id, { onDelete: "set null" }),
    reason: text("reason").notNull(),
    /** pending_approval | approved | sending | retry | submitted | rejected | failed | cancelled */
    status: text("status").notNull().default("pending_approval"),
    requestedBy: text("requested_by").notNull(),
    requestedAt: ts("requested_at").notNull().defaultNow(),
    approvedBy: text("approved_by"),
    approvedAt: ts("approved_at"),
    cancelledBy: text("cancelled_by"),
    cancelledReason: text("cancelled_reason"),
    cancelledAt: ts("cancelled_at"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at"),
    lastHttpStatus: integer("last_http_status"),
    lastError: text("last_error"),
    submittedAt: ts("submitted_at"),
  },
  (t) => [
    uniqueIndex("seo_indexing_submission_dedupe").on(t.provider, t.url, t.revision).where(sql`${t.status} <> 'cancelled'`),
    index("seo_indexing_submission_due").on(t.provider, t.status, t.nextAttemptAt),
  ],
);

/** Every provider answer to a submission (KAN-221, D-426): a receipt, never proof of indexing. No foreign key: kept on rollback. */
export const seoIndexingReceipt = pgTable(
  "seo_indexing_receipt",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    submissionId: uuid("submission_id").notNull(),
    provider: text("provider").notNull(),
    url: text("url").notNull(),
    httpStatus: integer("http_status"),
    /** accepted | rejected | throttled | error */
    outcome: text("outcome").notNull(),
    detail: text("detail"),
    receivedAt: ts("received_at").notNull().defaultNow(),
  },
  (t) => [index("seo_indexing_receipt_provider").on(t.provider, t.receivedAt), index("seo_indexing_receipt_submission").on(t.submissionId)],
);

/** Indexing state observed by Search Console or Bing URL inspection only (KAN-221, D-426; CHECK on `source`). */
export const seoIndexingStatus = pgTable(
  "seo_indexing_status",
  {
    url: text("url").notNull(),
    /** search_console | bing_url_inspection */
    source: text("source").notNull(),
    /** indexed | not_indexed | unknown */
    state: text("state").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    checkedAt: ts("checked_at").notNull(),
  },
  (t) => [primaryKey({ name: "seo_indexing_status_pk", columns: [t.url, t.source] })],
);

/**
 * The attention scan's runs (KAN-222, D-427, migration 0136): which Search Console day they read, whether new
 * suggestions were paused, the method and thresholds used, counts per verdict and each evaluated page's verdict.
 */
export const seoAttentionScan = pgTable(
  "seo_attention_scan",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    asOf: date("as_of", { mode: "string" }),
    trigger: text("trigger").notNull().default("manual"),
    actor: text("actor"),
    paused: boolean("paused").notNull().default(false),
    methodVersion: text("method_version").notNull(),
    thresholdVersion: text("threshold_version").notNull(),
    thresholds: jsonb("thresholds").$type<Record<string, unknown>>().notNull().default({}),
    summary: jsonb("summary").$type<Record<string, unknown>>().notNull().default({}),
    evaluations: jsonb("evaluations").$type<unknown[]>().notNull().default([]),
    startedAt: ts("started_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
  },
  (t) => [index("seo_attention_scan_started_idx").on(t.startedAt)],
);

/**
 * One issue the attention scan found (KAN-222, D-427): a sustained loss, volatility or two of the site's pages sharing a
 * query. `issue_key` is stable across scans (the suggestion's fingerprint), so an issue is one row and at most one
 * suggestion however often it is seen. `calendar_id` is the article's existing Calendar item, never a new one.
 * `before_window` / `after_window` are observations around an accepted refresh, not a measure of its effect.
 */
export const seoAttentionIssue = pgTable(
  "seo_attention_issue",
  {
    issueKey: text("issue_key").primaryKey(),
    /** sustained_loss | cannibalisation | volatility */
    kind: text("kind").notNull(),
    page: text("page").notNull(),
    articleId: uuid("article_id").references(() => post.id, { onDelete: "set null" }),
    query: text("query"),
    /** open | resolved */
    state: text("state").notNull().default("open"),
    score: doublePrecision("score").notNull().default(0),
    confidence: text("confidence").notNull().default("low"),
    baseline: jsonb("baseline").$type<Record<string, unknown>>().notNull().default({}),
    affectedQueries: jsonb("affected_queries").$type<unknown[]>().notNull().default([]),
    reasons: jsonb("reasons").$type<string[]>().notNull().default([]),
    annotations: jsonb("annotations").$type<unknown[]>().notNull().default([]),
    recommendationId: uuid("recommendation_id"),
    calendarId: uuid("calendar_id"),
    lastScanId: uuid("last_scan_id").references(() => seoAttentionScan.id, { onDelete: "set null" }),
    seenCount: integer("seen_count").notNull().default(1),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    resolvedAt: ts("resolved_at"),
    acceptedAt: ts("accepted_at"),
    acceptedBy: text("accepted_by"),
    beforeWindow: jsonb("before_window").$type<Record<string, unknown>>(),
    afterWindow: jsonb("after_window").$type<Record<string, unknown>>(),
  },
  (t) => [index("seo_attention_issue_state_idx").on(t.state, t.score), index("seo_attention_issue_recommendation_idx").on(t.recommendationId)],
);

/** KAN-211 / D-416: a designed cloud experiment, its compiled specification, the last prerequisite checks and approval. */
export const labExperiment = pgTable(
  "lab_experiment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    experimentId: text("experiment_id").notNull(),
    title: text("title").notNull(),
    recipeId: text("recipe_id").notNull(),
    recipeVersion: integer("recipe_version").notNull(),
    calendarItemId: text("calendar_item_id"),
    provider: text("provider").notNull().default("aws"),
    accountId: uuid("account_id").references(() => labCloudAccount.id, { onDelete: "restrict" }),
    region: text("region").notNull(),
    spec: jsonb("spec").$type<Record<string, unknown>>().notNull(),
    specDigest: text("spec_digest").notNull(),
    /** draft | waiting_for_prerequisites | ready_for_approval | approved | queued | cancelled */
    status: text("status").notNull().default("draft"),
    checks: jsonb("checks").$type<unknown[]>().notNull().default([]),
    reasons: jsonb("reasons").$type<unknown[]>().notNull().default([]),
    reasonFingerprint: text("reason_fingerprint"),
    notifiedFingerprint: text("notified_fingerprint"),
    notifiedAt: ts("notified_at"),
    lastProbedAt: ts("last_probed_at"),
    approvedDigest: text("approved_digest"),
    approvedBy: text("approved_by"),
    approvedAt: ts("approved_at"),
    queuedAt: ts("queued_at"),
    teardownOwner: text("teardown_owner").notNull(),
    deadline: ts("deadline").notNull(),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedBy: text("updated_by"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("lab_experiment_one_id").on(t.experimentId), index("lab_experiment_status").on(t.status, t.updatedAt)],
);

/** KAN-211 / D-416: one queued stage job per experiment, specification digest and stage (the idempotency key). */
export const labExperimentStage = pgTable(
  "lab_experiment_stage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    experimentId: text("experiment_id")
      .notNull()
      .references(() => labExperiment.experimentId, { onDelete: "restrict" }),
    stage: text("stage").notNull(),
    specDigest: text("spec_digest").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    /** queued | running | succeeded | failed | cancelled */
    status: text("status").notNull().default("queued"),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("lab_experiment_stage_once").on(t.idempotencyKey), index("lab_experiment_stage_experiment").on(t.experimentId, t.createdAt)],
);

/** KAN-219 / D-424: one Lab run attributed to its experiment, article and configuration for cost (written by the Lab Manager). */
export const labCostRunLink = pgTable(
  "lab_cost_run_link",
  {
    runId: text("run_id").primaryKey(),
    experimentId: text("experiment_id"),
    articleId: text("article_id"),
    /** recipe@version, optionally /model: what a forecast is made for. */
    configKey: text("config_key").notNull(),
    model: text("model"),
    /** sha256 (hex) of the benchmark controls the run used; an equivalent configuration must share it. */
    controlsDigest: text("controls_digest"),
    /** Flow runs whose LiteLLM calls (seo_llm_usage.run_id) served this Lab run. */
    flowRunIds: text("flow_run_ids").array().notNull().default(sql`'{}'::text[]`),
    cleanupSeconds: integer("cleanup_seconds"),
    recordedBy: text("recorded_by"),
    recordedAt: ts("recorded_at").notNull().defaultNow(),
  },
  (t) => [index("lab_cost_run_link_config").on(t.configKey)],
);

/** KAN-219 / D-424: a settled invoice: its currency, total and price date. */
export const labCostInvoice = pgTable("lab_cost_invoice", {
  invoiceId: text("invoice_id").primaryKey(),
  provider: text("provider").notNull(),
  currency: text("currency").notNull(),
  total: numeric("total", { precision: 14, scale: 6 }).notNull(),
  priceDate: date("price_date", { mode: "string" }).notNull(),
  recordedBy: text("recorded_by"),
  recordedAt: ts("recorded_at").notNull().defaultNow(),
});

/** KAN-219 / D-424: one invoice line, stored once per invoice and line id; it may settle one accrued charge key. */
export const labCostInvoiceLine = pgTable(
  "lab_cost_invoice_line",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    invoiceId: text("invoice_id")
      .notNull()
      .references(() => labCostInvoice.invoiceId, { onDelete: "restrict" }),
    lineId: text("line_id").notNull(),
    settlesKey: text("settles_key"),
    /** llm | cloud | cleanup | other */
    source: text("source").notNull(),
    experimentId: text("experiment_id"),
    runId: text("run_id"),
    articleId: text("article_id"),
    amount: numeric("amount", { precision: 14, scale: 6 }).notNull(),
    /** This line completes its charge: the settled sum replaces the estimate. */
    final: boolean("final").notNull().default(false),
    recordedAt: ts("recorded_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("lab_cost_invoice_line_once").on(t.invoiceId, t.lineId)],
);

/** KAN-219 / D-424: a forecast recorded before approving an experiment, kept apart from accrued and settled amounts. */
export const labCostForecast = pgTable(
  "lab_cost_forecast",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    experimentId: text("experiment_id").notNull(),
    configKey: text("config_key").notNull(),
    /** baseline | candidate | static */
    method: text("method").notNull(),
    /** forecast | unknown */
    state: text("state").notNull(),
    currency: text("currency"),
    priceDate: date("price_date", { mode: "string" }),
    verifications: integer("verifications").notNull(),
    point: numeric("point", { precision: 14, scale: 6 }),
    low: numeric("low", { precision: 14, scale: 6 }),
    high: numeric("high", { precision: 14, scale: 6 }),
    durationSeconds: numeric("duration_seconds", { precision: 14, scale: 3 }),
    basis: jsonb("basis").$type<Record<string, unknown>>().notNull().default({}),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("lab_cost_forecast_experiment").on(t.experimentId, t.createdAt)],
);

/**
 * KAN-223 / D-428 (migration 0137): a versioned AI visibility query set. Activating a draft is its editorial review
 * (`reviewed_by`); the active version is the one paid collection asks; an earlier version can be restored. One active.
 */
export const seoAiQuerySet = pgTable(
  "seo_ai_query_set",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    version: integer("version").notNull(),
    label: text("label").notNull(),
    note: text("note"),
    /** draft | active | retired */
    status: text("status").notNull().default("draft"),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    reviewedBy: text("reviewed_by"),
    reviewedAt: ts("reviewed_at"),
    activatedAt: ts("activated_at"),
    retiredAt: ts("retired_at"),
    restoredFrom: integer("restored_from"),
  },
  (t) => [uniqueIndex("seo_ai_query_set_version_key").on(t.version)],
);

/** KAN-223 / D-428: one query of a query set version, with its intent, locale, market and the verified page meant to answer it. */
export const seoAiQuerySetItem = pgTable("seo_ai_query_set_item", {
  id: uuid("id").primaryKey().defaultRandom(),
  setId: uuid("set_id")
    .notNull()
    .references(() => seoAiQuerySet.id, { onDelete: "cascade" }),
  position: integer("position").notNull().default(0),
  query: text("query").notNull(),
  /** informational | how_to | comparison | troubleshooting | navigational | commercial */
  intent: text("intent").notNull(),
  locale: text("locale").notNull().default("en"),
  market: text("market").notNull().default("global"),
  targetPath: text("target_path"),
  /** seo_ai_prompts.id (raw SQL table, migration 0031) the job asks this query through. */
  promptId: uuid("prompt_id"),
});

/** KAN-223 / D-428: an admin's budget approval for paid queries of one query set version (estimate, cap, validity). */
export const seoAiBudgetApproval = pgTable(
  "seo_ai_budget_approval",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    querySetId: uuid("query_set_id")
      .notNull()
      .references(() => seoAiQuerySet.id, { onDelete: "cascade" }),
    queryVersion: integer("query_version").notNull(),
    providers: jsonb("providers").$type<string[]>().notNull().default([]),
    unitCosts: jsonb("unit_costs").$type<Record<string, unknown>>().notNull().default({}),
    runs: integer("runs").notNull(),
    estimateUsd: doublePrecision("estimate_usd").notNull(),
    maxUsd: doublePrecision("max_usd").notNull(),
    spentUsd: doublePrecision("spent_usd").notNull().default(0),
    validFrom: ts("valid_from").notNull(),
    validUntil: ts("valid_until").notNull(),
    /** pending | approved | rejected | revoked */
    status: text("status").notNull().default("pending"),
    note: text("note"),
    requestedBy: text("requested_by"),
    requestedAt: ts("requested_at").notNull().defaultNow(),
    decidedBy: text("decided_by"),
    decidedAt: ts("decided_at"),
    decisionNote: text("decision_note"),
  },
  (t) => [index("seo_ai_budget_approval_set_idx").on(t.querySetId, t.status)],
);

/** KAN-223 / D-428: one paid collection run: planned and collected answers (sampling coverage), estimate and spend. */
export const seoAiCollectionRun = pgTable(
  "seo_ai_collection_run",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    querySetId: uuid("query_set_id").references(() => seoAiQuerySet.id, { onDelete: "set null" }),
    queryVersion: integer("query_version"),
    approvalId: uuid("approval_id").references(() => seoAiBudgetApproval.id, { onDelete: "set null" }),
    trigger: text("trigger"),
    runOn: date("run_on", { mode: "string" }).notNull(),
    providers: jsonb("providers").$type<string[]>().notNull().default([]),
    notCollected: jsonb("not_collected").$type<unknown[]>().notNull().default([]),
    planned: integer("planned").notNull().default(0),
    collected: integer("collected").notNull().default(0),
    unavailable: integer("unavailable").notNull().default(0),
    estimateUsd: doublePrecision("estimate_usd").notNull().default(0),
    spentUsd: doublePrecision("spent_usd").notNull().default(0),
    status: text("status").notNull().default("running"),
    note: text("note"),
    startedAt: ts("started_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
  },
  (t) => [index("seo_ai_collection_run_day_idx").on(t.runOn)],
);

/**
 * KAN-223 / D-428: one dated observation of one query in one assistant (API answer or reviewed manual entry). No foreign
 * keys on purpose: observations are kept when query sets, runs or answers are rolled back or removed.
 */
export const seoAiObservation = pgTable(
  "seo_ai_observation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    observedOn: date("observed_on", { mode: "string" }).notNull(),
    /** api | manual */
    method: text("method").notNull(),
    provider: text("provider").notNull(),
    model: text("model"),
    querySetId: uuid("query_set_id"),
    queryVersion: integer("query_version"),
    itemId: uuid("item_id"),
    promptId: uuid("prompt_id"),
    query: text("query").notNull(),
    intent: text("intent"),
    locale: text("locale"),
    market: text("market"),
    runId: uuid("run_id"),
    answerId: uuid("answer_id"),
    /** linked_citation | unlinked_mention | absent | unavailable */
    mentionType: text("mention_type").notNull(),
    canonicalCitedUrls: jsonb("canonical_cited_urls").$type<string[]>().notNull().default([]),
    citedUrlsRaw: jsonb("cited_urls_raw").$type<string[]>().notNull().default([]),
    rejectedCitations: jsonb("rejected_citations").$type<unknown[]>().notNull().default([]),
    sources: jsonb("sources").$type<unknown[]>().notNull().default([]),
    mention: jsonb("mention").$type<Record<string, unknown>>().notNull().default({}),
    unavailableReason: text("unavailable_reason"),
    answerExcerpt: text("answer_excerpt"),
    evidence: text("evidence"),
    /** accepted | pending_review | rejected */
    reviewState: text("review_state").notNull().default("accepted"),
    enteredBy: text("entered_by"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: ts("reviewed_at"),
    reviewNote: text("review_note"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("seo_ai_observation_day_idx").on(t.observedOn, t.provider), index("seo_ai_observation_item_idx").on(t.itemId, t.observedOn)],
);

/** KAN-224 / D-429: one delivery of an approved, published article to a channel, audience and account. */
export const contentDistribution = pgTable(
  "content_distribution",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    postId: uuid("post_id").notNull(),
    postVersion: integer("post_version").notNull(),
    sourceHash: text("source_hash").notNull(),
    /** linkedin | x | newsletter | rss | github */
    channel: text("channel").notNull(),
    audience: text("audience").notNull(),
    account: text("account").notNull(),
    scheduleAt: ts("schedule_at").notNull(),
    title: text("title"),
    body: text("body").notNull(),
    link: text("link").notNull(),
    media: jsonb("media").$type<Record<string, unknown> | null>(),
    campaign: jsonb("campaign").$type<Record<string, string>>().notNull().default({}),
    checks: jsonb("checks").$type<unknown[]>().notNull().default([]),
    digest: text("digest").notNull(),
    /** draft | approved | sending | retry | ambiguous | parked | sent | stale | failed | cancelled */
    status: text("status").notNull().default("draft"),
    approvedBy: text("approved_by"),
    approvedByLabel: text("approved_by_label"),
    approvedAt: ts("approved_at"),
    approvedDigest: text("approved_digest"),
    idempotencyKey: text("idempotency_key"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at"),
    lastError: text("last_error"),
    providerRef: text("provider_ref"),
    providerUrl: text("provider_url"),
    sentAt: ts("sent_at"),
    statusReason: text("status_reason"),
    followUpRequired: boolean("follow_up_required").notNull().default(false),
    followUpNote: text("follow_up_note"),
    createdBy: text("created_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("content_distribution_due").on(t.status, t.scheduleAt), index("content_distribution_post").on(t.postId, t.createdAt)],
);

/** KAN-224 / D-429: every attempt and provider answer of a delivery (no address, no credential). Kept on rollback. */
export const contentDistributionReceipt = pgTable(
  "content_distribution_receipt",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deliveryId: uuid("delivery_id").notNull(),
    postId: uuid("post_id").notNull(),
    channel: text("channel").notNull(),
    event: text("event").notNull(),
    idempotencyKey: text("idempotency_key"),
    httpStatus: integer("http_status"),
    providerRef: text("provider_ref"),
    providerUrl: text("provider_url"),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    actor: text("actor").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("content_distribution_receipt_delivery").on(t.deliveryId, t.createdAt), index("content_distribution_receipt_channel").on(t.channel, t.event, t.createdAt)],
);

/** KAN-224 / D-429: newsletter recipients excluded from distribution, by Mailchimp member hash (no address stored). */
export const contentDistributionSuppression = pgTable(
  "content_distribution_suppression",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    channel: text("channel").notNull(),
    recipientHash: text("recipient_hash").notNull(),
    /** unsubscribed | bounced | complaint | manual */
    reason: text("reason").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("content_distribution_suppression_once").on(t.channel, t.recipientHash)],
);

/**
 * KAN-220 / D-425 (migration 0134): the pinned configuration of a task family (model, prompt, toolchain, region,
 * resource size), versioned. A promotion or a reversal adds a version and supersedes the previous one; rows are never
 * deleted, so every model reference a family has used stays on record. One pinned (not superseded) row per family.
 */
export const modelOptBaseline = pgTable(
  "model_opt_baseline",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    family: text("family").notNull(),
    version: integer("version").notNull(),
    config: jsonb("config").$type<Record<string, unknown>>().notNull(),
    configDigest: text("config_digest").notNull(),
    /** initial | promotion | reversal */
    source: text("source").notNull(),
    reason: text("reason").notNull(),
    rolloutId: uuid("rollout_id"),
    pinnedBy: text("pinned_by").notNull(),
    pinnedAt: ts("pinned_at").notNull().defaultNow(),
    supersededAt: ts("superseded_at"),
  },
  (t) => [uniqueIndex("model_opt_baseline_version").on(t.family, t.version), uniqueIndex("model_opt_baseline_pinned").on(t.family).where(sql`superseded_at IS NULL`)],
);

/** KAN-220 / D-425: a recorded set of paired measurements (baseline and one candidate on the same cases). Immutable evidence. */
export const modelOptMeasurement = pgTable(
  "model_opt_measurement",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    family: text("family").notNull(),
    label: text("label").notNull(),
    source: text("source").notNull(),
    baselineConfig: jsonb("baseline_config").$type<Record<string, unknown>>().notNull(),
    baselineDigest: text("baseline_digest").notNull(),
    candidateConfig: jsonb("candidate_config").$type<Record<string, unknown>>().notNull(),
    candidateDigest: text("candidate_digest").notNull(),
    pairs: jsonb("pairs").$type<unknown[]>().notNull(),
    pairCount: integer("pair_count").notNull(),
    contentDigest: text("content_digest").notNull(),
    recordedBy: text("recorded_by").notNull(),
    recordedAt: ts("recorded_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("model_opt_measurement_once").on(t.contentDigest), index("model_opt_measurement_family").on(t.family, t.recordedAt)],
);

/** KAN-220 / D-425: a qualified candidate put up for a person's review, with the comparison snapshot it was proposed on. */
export const modelOptRecommendation = pgTable(
  "model_opt_recommendation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    family: text("family").notNull(),
    baselineVersion: integer("baseline_version").notNull(),
    measurementId: uuid("measurement_id")
      .notNull()
      .references(() => modelOptMeasurement.id),
    candidateConfig: jsonb("candidate_config").$type<Record<string, unknown>>().notNull(),
    candidateDigest: text("candidate_digest").notNull(),
    /** qualified | rejected | insufficient_sample | needs_evidence | no_benefit | stale_baseline (only qualified is ever stored by the app) */
    state: text("state").notNull(),
    result: jsonb("result").$type<Record<string, unknown>>().notNull(),
    thresholdsVersion: text("thresholds_version").notNull(),
    /** proposed | approved | rejected | superseded */
    status: text("status").notNull().default("proposed"),
    createdBy: text("created_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    reviewedBy: text("reviewed_by"),
    reviewedAt: ts("reviewed_at"),
    reviewReason: text("review_reason"),
  },
  (t) => [index("model_opt_recommendation_family").on(t.family, t.createdAt), uniqueIndex("model_opt_recommendation_open").on(t.measurementId, t.baselineVersion).where(sql`status IN ('proposed', 'approved')`)],
);

/**
 * KAN-220 / D-425: the versioned change request an approved recommendation becomes, applied through the family's
 * configuration owner by an admin: prepared → applied → promoted, or reversed / stopped. One open rollout per family.
 */
export const modelOptRollout = pgTable(
  "model_opt_rollout",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    recommendationId: uuid("recommendation_id")
      .notNull()
      .references(() => modelOptRecommendation.id),
    family: text("family").notNull(),
    fromVersion: integer("from_version").notNull(),
    fromConfig: jsonb("from_config").$type<Record<string, unknown>>().notNull(),
    toConfig: jsonb("to_config").$type<Record<string, unknown>>().notNull(),
    /** runtime_setting | git */
    ownerKind: text("owner_kind").notNull(),
    ownerRef: text("owner_ref").notNull(),
    /** prepared | applied | promoted | reversed | stopped */
    stage: text("stage").notNull().default("prepared"),
    priorValue: text("prior_value"),
    appliedValue: text("applied_value"),
    changeRef: text("change_ref"),
    revertRef: text("revert_ref"),
    history: jsonb("history").$type<{ stage: string; at: string; by: string; note: string }[]>().notNull().default([]),
    createdBy: text("created_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("model_opt_rollout_open").on(t.family).where(sql`stage IN ('prepared', 'applied')`), index("model_opt_rollout_recommendation").on(t.recommendationId)],
);

/**
 * One execution of an approved cloud experiment (KAN-213, D-418): approval, digests, its own remote state key, the
 * worker's lease, phase and outcome, sanitised inventory before and after, evidence and actual timestamps.
 */
export const labExperimentRun = pgTable(
  "lab_experiment_run",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    experimentId: text("experiment_id")
      .notNull()
      .references(() => labExperiment.experimentId, { onDelete: "restrict" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => labCloudAccount.id, { onDelete: "restrict" }),
    approvalId: uuid("approval_id")
      .notNull()
      .references(() => labInfraApproval.id, { onDelete: "restrict" }),
    region: text("region").notNull(),
    sourceDigest: text("source_digest").notNull(),
    planDigest: text("plan_digest"),
    stateBucket: text("state_bucket").notNull(),
    stateKey: text("state_key").notNull(),
    /** claimed | applying | running | destroying | verifying | completed | cleanup_failed */
    phase: text("phase").notNull().default("claimed"),
    /** succeeded | failed | timeout | cancelled | partial_apply | crashed */
    outcome: text("outcome"),
    leaseOwner: text("lease_owner").notNull(),
    leaseExpiresAt: ts("lease_expires_at").notNull(),
    takeovers: integer("takeovers").notNull().default(0),
    cancelRequestedAt: ts("cancel_requested_at"),
    cancelRequestedBy: text("cancel_requested_by"),
    inventoryBefore: jsonb("inventory_before").$type<unknown[]>().notNull().default([]),
    inventoryAfter: jsonb("inventory_after").$type<unknown[] | null>(),
    evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
    destroyAttempts: integer("destroy_attempts").notNull().default(0),
    error: text("error"),
    startedAt: ts("started_at").notNull().defaultNow(),
    applyStartedAt: ts("apply_started_at"),
    appliedAt: ts("applied_at"),
    workloadStartedAt: ts("workload_started_at"),
    workloadEndedAt: ts("workload_ended_at"),
    destroyStartedAt: ts("destroy_started_at"),
    destroyedAt: ts("destroyed_at"),
    verifiedAt: ts("verified_at"),
    createdBy: text("created_by"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("lab_experiment_run_once").on(t.experimentId, t.approvalId), index("lab_experiment_run_account").on(t.accountId, t.phase)],
);

/** Raw benchmark records of one experiment run (KAN-214, D-419, migration 0129): append-only. */
export const labBenchmarkRaw = pgTable(
  "lab_benchmark_raw",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => labExperimentRun.id, { onDelete: "restrict" }),
    experimentId: text("experiment_id")
      .notNull()
      .references(() => labExperiment.experimentId, { onDelete: "restrict" }),
    rawDigest: text("raw_digest").notNull(),
    recordCount: integer("record_count").notNull(),
    matrix: jsonb("matrix").notNull(),
    build: jsonb("build").notNull(),
    records: jsonb("records").notNull(),
    recordedBy: text("recorded_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("lab_benchmark_raw_once").on(t.runId, t.rawDigest), index("lab_benchmark_raw_experiment").on(t.experimentId, t.createdAt)],
);

/** Analyses of a raw benchmark set (D-419): one current summary per analysis version; invalidated, never edited. */
export const labBenchmarkSummary = pgTable(
  "lab_benchmark_summary",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    rawId: uuid("raw_id")
      .notNull()
      .references(() => labBenchmarkRaw.id, { onDelete: "restrict" }),
    experimentId: text("experiment_id").notNull(),
    analysisVersion: text("analysis_version").notNull(),
    status: text("status").notNull(),
    summary: jsonb("summary").notNull(),
    pricing: jsonb("pricing"),
    createdBy: text("created_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    invalidatedAt: ts("invalidated_at"),
    invalidatedReason: text("invalidated_reason"),
  },
  (t) => [
    uniqueIndex("lab_benchmark_summary_current").on(t.rawId, t.analysisVersion).where(sql`${t.status} <> 'invalidated'`),
    index("lab_benchmark_summary_experiment").on(t.experimentId, t.createdAt),
  ],
);

/** Raw bytes (PostgreSQL bytea), as a Buffer. */
const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (v) => Buffer.from(v),
});

/**
 * Experiment media (D-420): one visual of a Lab run, captured on the isolated automation display or rendered offline
 * from stored data, with its hash, source, revision, chart input, alt text, caption and retention. Bytes stay here
 * until approved; only approved assets are copied to R2.
 */
export const labMediaAsset = pgTable(
  "lab_media_asset",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    experimentId: text("experiment_id")
      .notNull()
      .references(() => labExperiment.experimentId, { onDelete: "restrict" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => labExperimentRun.id, { onDelete: "restrict" }),
    /** chart | screenshot | terminal | recording | clip | gif */
    kind: text("kind").notNull(),
    /** captured | rendered */
    origin: text("origin").notNull(),
    /** pending_review | approved | quarantined | failed | retired */
    status: text("status").notNull(),
    revision: text("revision").notNull(),
    source: jsonb("source").$type<Record<string, unknown>>().notNull(),
    chartInput: jsonb("chart_input").$type<Record<string, unknown> | null>(),
    sha256: text("sha256"),
    bytes: integer("bytes"),
    contentType: text("content_type"),
    body: bytea("body"),
    altText: text("alt_text"),
    caption: text("caption"),
    safety: jsonb("safety").$type<Record<string, unknown>>().notNull().default({}),
    redactions: integer("redactions").notNull().default(0),
    failure: text("failure"),
    capturedAt: ts("captured_at"),
    renderedAt: ts("rendered_at"),
    retentionDays: integer("retention_days").notNull(),
    deleteAfter: ts("delete_after").notNull(),
    r2Key: text("r2_key"),
    approvedBy: text("approved_by"),
    approvedAt: ts("approved_at"),
    quarantinedBy: text("quarantined_by"),
    quarantinedAt: ts("quarantined_at"),
    quarantineReason: text("quarantine_reason"),
    createdBy: text("created_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("lab_media_asset_once").on(t.runId, t.kind, t.sha256).where(sql`${t.sha256} IS NOT NULL`),
    index("lab_media_asset_experiment").on(t.experimentId, t.createdAt),
  ],
);

/** MOKS-Labs branding settings (KAN-195, KAN-197, D-430, migration 0139): versioned, one active row. */
export const labBrandSettings = pgTable(
  "lab_brand_settings",
  {
    version: integer("version").primaryKey(),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull(),
    digest: text("digest").notNull(),
    active: boolean("active").notNull().default(false),
    note: text("note"),
    createdBy: text("created_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("lab_brand_settings_active").on(t.active).where(sql`${t.active}`)],
);

/**
 * A branded derivative of a Lab media master (KAN-195, D-430, migration 0139): article, preview, thumbnail, download or
 * export copy, its own checksum beside the master's, the branding it was made with, placement, transformation history
 * and the per-frame verification. Only published derivatives are in public R2; masters never are.
 */
export const labMediaDerivative = pgTable(
  "lab_media_derivative",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => labMediaAsset.id, { onDelete: "restrict" }),
    experimentId: text("experiment_id").notNull(),
    runId: uuid("run_id").notNull(),
    /** article | preview | thumbnail | download | export */
    variant: text("variant").notNull(),
    /** ready | published | failed | retired */
    status: text("status").notNull(),
    masterSha256: text("master_sha256").notNull(),
    sha256: text("sha256"),
    bytes: integer("bytes"),
    contentType: text("content_type"),
    width: integer("width"),
    height: integer("height"),
    frames: integer("frames"),
    body: bytea("body"),
    brandVersion: integer("brand_version").notNull(),
    brandDigest: text("brand_digest").notNull(),
    placement: jsonb("placement").$type<Record<string, unknown> | null>(),
    tone: text("tone"),
    transform: jsonb("transform").$type<string[]>().notNull().default([]),
    verification: jsonb("verification").$type<Record<string, unknown> | null>(),
    r2Key: text("r2_key"),
    error: text("error"),
    articlePostId: uuid("article_post_id"),
    articleRevision: text("article_revision"),
    createdBy: text("created_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    publishedAt: ts("published_at"),
    retiredAt: ts("retired_at"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("lab_media_derivative_once")
      .on(t.assetId, t.variant, t.brandDigest, t.masterSha256)
      .where(sql`${t.status} IN ('ready', 'published')`),
    index("lab_media_derivative_asset").on(t.assetId, t.createdAt),
    index("lab_media_derivative_sha").on(t.sha256).where(sql`${t.sha256} IS NOT NULL`),
    index("lab_media_derivative_experiment").on(t.experimentId, t.status),
  ],
);

/**
 * Publication of an experiment's reproducible code and sanitised results (KAN-216, D-421, migration 0131): one
 * bundle per digest, its files as checked, findings, the owner's approval of that digest, the review branch and pull
 * request in the experiment code repository, the immutable merge commit, applied callbacks and the linked article
 * revision.
 */
export const labPublication = pgTable(
  "lab_publication",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    experimentId: text("experiment_id")
      .notNull()
      .references(() => labExperiment.experimentId, { onDelete: "restrict" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => labExperimentRun.id, { onDelete: "restrict" }),
    summaryId: uuid("summary_id")
      .notNull()
      .references(() => labBenchmarkSummary.id, { onDelete: "restrict" }),
    bundleDigest: text("bundle_digest").notNull(),
    publishVersion: text("publish_version").notNull(),
    files: jsonb("files").$type<{ path: string; content: string; mode?: "0644" | "0755" }[]>().notNull(),
    findings: jsonb("findings").$type<{ code: string; path: string; detail: string }[]>().notNull().default([]),
    /** blocked | ready | approved | submitted | merged | closed | failed | superseded */
    status: text("status").notNull(),
    repo: text("repo").notNull(),
    branch: text("branch").notNull(),
    directory: text("directory").notNull(),
    baseBranch: text("base_branch"),
    prNumber: integer("pr_number"),
    prUrl: text("pr_url"),
    headSha: text("head_sha"),
    mergeSha: text("merge_sha"),
    approvedDigest: text("approved_digest"),
    approvedBy: text("approved_by"),
    approvedAt: ts("approved_at"),
    submittedAt: ts("submitted_at"),
    mergedAt: ts("merged_at"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    lastErrorCode: text("last_error_code"),
    alertedFingerprint: text("alerted_fingerprint"),
    alertedAt: ts("alerted_at"),
    deliveries: jsonb("deliveries").$type<string[]>().notNull().default([]),
    articlePostId: uuid("article_post_id").references(() => post.id, { onDelete: "restrict" }),
    articleRevisionId: uuid("article_revision_id").references(() => revision.id, { onDelete: "restrict" }),
    linkedBy: text("linked_by"),
    linkedAt: ts("linked_at"),
    createdBy: text("created_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("lab_publication_once").on(t.experimentId, t.bundleDigest),
    index("lab_publication_experiment").on(t.experimentId, t.createdAt),
    index("lab_publication_pr").on(t.repo, t.prNumber).where(sql`${t.prNumber} IS NOT NULL`),
  ],
);
