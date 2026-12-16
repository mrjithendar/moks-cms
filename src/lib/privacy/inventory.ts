/**
 * Every table that holds data about a person, and what an export and an erasure do with it (D-139, docs/PRIVACY.md).
 *
 * One list for the whole database, not only src/db/schema.ts: the SEO agent's tables are created by migrations too.
 * tests/privacy-inventory.test.ts reads the migrated database and fails when a table has a column that ties a row to a
 * person (see `isPersonColumn`) that this list does not name, and erases a person who has a row in every table here to
 * check that each treatment is what actually happens. Pure data: the account page, the admin page and the docs test
 * import it.
 */

/** What an erasure does with the person's rows in a table. */
export type Treatment = "erased" | "anonymised" | "kept";

export type InventoryEntry = {
  table: string;
  /** The columns that tie a row to the person: an account id, or an email address. */
  columns: string[];
  /** How the person's rows are found: by their account, or by their email address (also without an account). */
  by: "account" | "email";
  /** Where the export puts these rows ("practice.notes" = the notes of the practice section), or null: not exported. */
  exported: string | null;
  erasure: Treatment;
  /** Plain words: what the rows are, and why they are exported, erased, anonymised or kept. */
  note: string;
};

/** What replaces a name, an email address or an account id where a record is kept. */
export const ERASED_LABEL = "erased user";

/** How a comment of an erased account is signed under the post. */
export const FORMER_MEMBER = "Former member";

/**
 * A column that ties a row to a person: an account id or an email address by its name, or any foreign key to the
 * user table. A new column like this needs an entry below (the inventory test fails until it has one).
 */
export function isPersonColumn(name: string, referencesUser = false): boolean {
  return referencesUser || /^(user_id|email|actor_id|recipient)$/.test(name) || /(_user_id|_email|_by_id)$/.test(name);
}

/**
 * Text columns that name who did something to a site record (created_by, decided_by, actor, author…). The records are
 * the site's and stay; where such a column holds the erased person's email address or account id, the erasure
 * replaces it with ERASED_LABEL. Columns with a foreign key to the user table are left to it (and listed below).
 */
export const ATTRIBUTION_COLUMN = /(_by|_by_id|_by_label)$|^(actor|author)$/;

const practice = (table: string, key: string, what: string): InventoryEntry => ({
  table,
  columns: ["user_id"],
  by: "account",
  exported: `practice.${key}`,
  erasure: "erased",
  note: `Python practice: ${what}. Exported by the practice module's own export, deleted with the account.`,
});

export const INVENTORY: InventoryEntry[] = [
  // The account and signing in.
  { table: "user", columns: ["email"], by: "account", exported: "account", erasure: "erased", note: "The account: name, email address, picture, bio, website, social links, role. Deleted; an uploaded picture is deleted from storage too." },
  { table: "account", columns: ["user_id"], by: "account", exported: "signInMethods", erasure: "erased", note: "Sign-in methods (email and password, Google, GitHub). Exported without password hashes or provider tokens." },
  { table: "session", columns: ["user_id"], by: "account", exported: "sessions", erasure: "erased", note: "Signed-in sessions: when, IP address and browser. Exported without the session token; every session ends." },
  { table: "verification", columns: ["value"], by: "account", exported: null, erasure: "erased", note: "Password-reset and invitation links not used yet (one-time secrets, not exported)." },
  { table: "audit_log", columns: ["actor_id"], by: "account", exported: "activity", erasure: "anonymised", note: "The security record of sign-ins and actions. Exported: the person's own entries. Kept as the site's security record, with the account id, email address and name in it replaced by \"erased user\"; IP addresses stay until the audit-log retention (AUDIT_LOG_RETENTION_DAYS) removes the entries." },
  { table: "privacy_request", columns: ["user_id", "email", "actor_id"], by: "account", exported: "privacyRequests", erasure: "kept", note: "The record of each export and erasure: what was asked, by whom, when, and counts of what was done (never the data). Kept; the email address is removed when an erasure for it completes, a keyed hash stays so an admin can confirm the address was erased." },
  { table: "api_key", columns: ["user_id"], by: "account", exported: "apiKeys", erasure: "erased", note: "API keys: name, scopes and dates (never the key). Deleted, so every key stops working." },
  { table: "seo_mcp_grants", columns: ["user_id"], by: "account", exported: "assistantConnections", erasure: "erased", note: "AI assistants (MCP clients) allowed to use the site: client, scopes, dates. Deleted with their codes and tokens." },
  { table: "lab_runner", columns: ["registered_by"], by: "account", exported: null, erasure: "anonymised", note: "The Lab runner record (D-404): which admin's enrolment key registered it. Kept for the Lab, without who registered it." },
  { table: "lab_target", columns: ["created_by", "updated_by"], by: "account", exported: null, erasure: "anonymised", note: "Lab execution targets (D-406): which admin added or last changed one. Kept for the Lab, without who changed it." },

  // Writing (staff).
  { table: "author_profile", columns: ["user_id"], by: "account", exported: "authorProfile", erasure: "erased", note: "The public author page and byline. Deleted." },
  { table: "author_experience", columns: ["author_id", "approved_by", "revoked_by", "created_by"], by: "account", exported: "authorExperiences", erasure: "erased", note: "Experiences the author approved for AI drafts to write about (D-388): exported and deleted with the account. Where the person only approved or revoked another author's experience, that row stays without the link to them." },
  { table: "post", columns: ["author_id"], by: "account", exported: "posts", erasure: "kept", note: "Posts are the site's content. Exported as a list (title, address, status, dates). An account that still owns posts cannot be erased: an admin reassigns or deletes them first." },
  { table: "revision", columns: ["author_id"], by: "account", exported: null, erasure: "anonymised", note: "Saved versions of posts and pages are the site's history: kept, without the link to the account." },
  { table: "autosave", columns: ["user_id"], by: "account", exported: null, erasure: "erased", note: "Unsaved editor work in progress. Deleted." },
  { table: "preview", columns: ["user_id"], by: "account", exported: null, erasure: "erased", note: "Short-lived preview links of unsaved drafts. Deleted." },
  { table: "media", columns: ["uploaded_by"], by: "account", exported: null, erasure: "anonymised", note: "Files in the media library are site content: kept, without who uploaded them." },
  { table: "site_image", columns: ["uploaded_by"], by: "account", exported: null, erasure: "anonymised", note: "Site images pushed through the API: kept, without who pushed them." },
  { table: "image_generation", columns: ["user_id"], by: "account", exported: null, erasure: "anonymised", note: "Generated images and videos (site work): kept, without who asked for them." },
  { table: "media_generation_job", columns: ["user_id"], by: "account", exported: null, erasure: "anonymised", note: "Image and video generation requests (site work): kept, without who asked for them." },
  { table: "media_alt_run", columns: ["started_by"], by: "account", exported: null, erasure: "anonymised", note: "Bulk AI alt-text runs for the media library (site work): kept, without who started them." },
  { table: "media_alt_suggestion", columns: ["created_by", "decided_by"], by: "account", exported: null, erasure: "anonymised", note: "AI alt-text suggestions for media library images (site work): kept, without who requested or reviewed them." },
  { table: "content_export", columns: ["requested_by_id"], by: "account", exported: null, erasure: "anonymised", note: "Content exports with media files an admin made (Tools → Export & import; site work, never a person's data): kept, without who made them." },
  { table: "seo_editorial_calendar", columns: ["owner_id", "scheduled_by", "approved_by", "publish_request_by"], by: "account", exported: null, erasure: "anonymised", note: "Editorial calendar entries: kept, without their owner, who scheduled them, who approved them for publication (D-181; the approver's label too) and who asked to publish them once their waits cleared (D-192: the request is then withdrawn)." },
  { table: "seo_publication_audit", columns: ["actor_id"], by: "account", exported: null, erasure: "anonymised", note: "The append-only record of publishing decisions (D-354: approvals, publications, refusals, live checks): kept, with who acted and their address in the detail replaced by \"erased user\"; what happened, to which version and when stays." },
  { table: "seo_drafts", columns: ["decided_by_id"], by: "account", exported: null, erasure: "anonymised", note: "SEO agent drafts: kept, with who decided on them replaced by \"erased user\"." },
  { table: "seo_draft_approvals", columns: ["approved_by_id"], by: "account", exported: null, erasure: "anonymised", note: "Approvals of SEO agent drafts: kept, with who approved them replaced by \"erased user\"." },
  { table: "seo_reports", columns: ["created_by_id"], by: "account", exported: null, erasure: "anonymised", note: "SEO and CrewAI reports: kept, with who created them replaced by \"erased user\"." },
  { table: "seo_report_deliveries", columns: ["recipient"], by: "email", exported: null, erasure: "anonymised", note: "Reports emailed to an address: the delivery history is kept, with the address replaced by \"erased user\"." },

  // Readers.
  { table: "comment", columns: ["user_id"], by: "account", exported: "comments", erasure: "anonymised", note: "Comments stay so threads remain readable, signed \"Former member\", without the link to the account. Comments the person deleted are already empty." },
  { table: "comment_like", columns: ["user_id"], by: "account", exported: "commentLikes", erasure: "erased", note: "Likes on comments. Deleted." },
  { table: "comment_report", columns: ["user_id"], by: "account", exported: "commentReports", erasure: "erased", note: "Reports the person made about comments. Deleted." },
  { table: "contact_message", columns: ["email"], by: "email", exported: "messages", erasure: "erased", note: "Contact messages and hire-me enquiries sent from the address. Deleted." },
  { table: "cal_booking", columns: ["attendee_email"], by: "email", exported: "bookings", erasure: "anonymised", note: "Calls booked with the address: the time slot stays in the booking history; name, email, time zone, notes, location and title are cleared." },
  { table: "hire_payment", columns: ["email"], by: "email", exported: "payments", erasure: "kept", note: "Payments for calls are kept for tax and accounting, with the name and email they were made under, and listed in the confirmation." },
  { table: "invoice", columns: ["client_email"], by: "email", exported: "invoices", erasure: "kept", note: "Invoices addressed to the person are kept for tax law (a sent invoice cannot be changed) and listed in the confirmation." },

  // Python practice: the module's own export (lib/practice/profile.ts exportPracticeData) and its tables.
  practice("practice_profile", "profile", "preferences, public name, XP and streaks"),
  practice("practice_progress", "progress", "progress on each problem, including draft code"),
  practice("practice_skill", "skills", "skill counters per topic"),
  practice("practice_session", "sessions", "practice sessions"),
  practice("practice_submission", "submissions", "submitted code and its results"),
  practice("practice_bookmark", "bookmarks", "bookmarked problems"),
  practice("practice_note", "notes", "notes on problems"),
  practice("practice_achievement", "achievements", "badges"),
  practice("practice_activity_event", "activity", "the activity history"),
  { table: "practice_ai_usage", columns: ["user_id"], by: "account", exported: "practice.aiUsage", erasure: "anonymised", note: "Python practice: AI tutor calls (tokens and cost, never prompts or answers). Kept for cost reporting, without the link to the account." },
];

/** Stored, but with no link to an account or an email address: nothing to export or erase for a person. */
export const NOT_LINKED: { what: string; why: string }[] = [
  { what: "Ask the Blog questions", why: "stored without an account or email address (only a daily-rotating hash of the IP address, and only for ASK_BLOG_RETENTION_DAYS), so they cannot be found for a person" },
  { what: "Page views and visitor analytics", why: "counted per page, not per person" },
];

/** The entries an erasure keeps for tax or legal reasons (listed to the person before and after). */
export const KEPT_FOR_LEGAL_REASONS = INVENTORY.filter((e) => e.erasure === "kept" && e.by === "email");

export const inventoryEntry = (table: string) => INVENTORY.find((e) => e.table === table);
