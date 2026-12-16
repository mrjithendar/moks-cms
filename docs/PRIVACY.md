# Personal data: export and erasure (D-139)

Since 2026-12-03 a signed-in person can download everything the site stores about them and delete their account
themselves, and an admin can do either for someone who asks by email. Code: `src/lib/privacy/` (`inventory.ts` the
list below, `service.ts` export and erasure, `tokens.ts` the signed link), `src/app/account/settings/` and
`src/app/account/delete/` (the person), `src/app/admin/privacy/` and `src/app/api/admin/privacy/export/` (admins),
`src/app/api/account/export/` (the person's download). Migration `0052_privacy_requests.sql`.

## What a person can do (Account settings)

- **Your data → Download my data (JSON).** One file with everything in the "Exported as" column below: the account,
  sign-in methods and sessions (never password hashes or tokens), their own audit-log entries (sign-ins), comments,
  likes and reports, API keys and assistant connections (never the keys), bookings, payments and invoices addressed
  to their email address, messages they sent, the posts they wrote (a list) and their Python practice data (the practice
  module's own export, `exportPracticeData`). The file goes straight to the browser and is never stored. POST only,
  from this site only; ten downloads an hour per account (a security limit, not a quota).
- **Delete your account → Email me a link to delete my account.**
  1. Needs a **sign-in within the last hour** (the same fresh-session rule as connecting a sign-in method,
     `FRESH_SESSION_SECONDS`), whatever the sign-in method (password, Google or GitHub; the site has no magic links).
     An older session gets "Sign in again", which opens `/login?reauth=1`.
  2. Needs **working email**. When email is off or not configured, the section says so and offers no button; when the
     provider refuses the message, the request is recorded as failed and the person is told nothing was sent or
     deleted (AGENTS.md rule 8).
  3. The email holds a **signed link** to `/account/delete?token=…`, valid for **24 hours** and once
     (`ERASURE_LINK_HOURS`, a security window like a password-reset link's). Asking again replaces the earlier link.
     Three requests an hour per account.
  4. Opening the link deletes nothing (mail scanners open links): the page lists what will be erased, anonymised and
     kept, and only **Delete my account** erases. No sign-in is needed there; the link is the proof. If this browser
     was signed in as the account, its session cookie is cleared, and the page after it clears the editor's local
     drafts and the admin-bar hint.
  5. The person gets an email afterwards listing what was erased and **the invoices and payments that were kept**.
- **Refused:** the only admin account (the site always keeps one), and an account that still owns posts (an admin
  reassigns or deletes them first, as for Admin → Users → Delete).

## What an admin can do (Users → Privacy requests, `/admin/privacy`)

- **Export a person's data:** an email address → the same JSON file, for an account or for an address without one
  (messages, bookings, payments, invoices). Recorded and audited; never stored.
- **Erase a person's data:** an email address → **Review erasure** shows the account, what would be erased,
  anonymised and kept (invoices and payments listed), earlier erasures of the address, and anything that blocks it.
  Typing the address again and **Erase now** runs it. Needs a sign-in within the last hour. Refuses the admin's own
  account (Account settings is for that), the only admin, and an account that owns posts. Works for an address
  without an account too.
- **The list:** every export and erasure, newest first: when, type, the person (the address, until it is erased),
  who asked (the person or which admin), status (pending, expired, completed, cancelled, failed), when it completed
  and what was done (counts). A completed erasure whose account exists again, after a backup from before it was
  restored, is flagged at the top and in its row: erase it again.
- Demo accounts see the page but can neither export nor erase.

## Records of requests, and the audit log

- `privacy_request`: one row per export or erasure, with counts only (`result`), **never the exported data**. Its
  `email` is cleared when an erasure for that address completes; `email_hash` (HMAC-SHA256 with a key derived from
  BETTER_AUTH_SECRET) stays, so an admin can still see that an address was erased. Backups treat it like the audit
  log (`append`): a restore never takes back a newer erasure's record.
- Audit actions: `privacy.export`, `privacy.erase_requested` (with `emailSent`), `privacy.erase_completed` (warning).
  The target is `privacy_request:<id>`; the detail holds the request id, who asked and counts. In the audit log's
  "Users & roles" category.

## The inventory

`src/lib/privacy/inventory.ts` (`INVENTORY`) lists every table, in the whole database (the SEO agent's tables too), that
holds data about a person by account id or email address. `tests/privacy-inventory.test.ts` fails when a column that
ties a row to a person (`user_id`, `email`, `actor_id`, `recipient`, any `…_user_id`, `…_email` or `…_by_id`, or any
foreign key to `user`) is not listed, when a listed table or column does not exist, when a foreign key's ON DELETE
disagrees with the treatment, or when a table is missing from this page. `tests/privacy.test.ts` puts a row for one
person in every table, exports it (every exported part must be filled) and erases it (every treatment must hold, and
her address may remain only in invoices and payments).

| Table | Found by | Exported as | On erasure | What and why |
|---|---|---|---|---|
| `user` | account | `account` | erased | The account: name, email, picture, bio, links, role. The uploaded picture file is deleted from storage too |
| `account` | account | `signInMethods` | erased | Sign-in methods, without password hashes or provider tokens |
| `session` | account | `sessions` | erased | When, IP and browser, never the token. Every session ends (Redis too) |
| `verification` | account | — | erased | Password-reset and invitation links not used yet (secrets) |
| `audit_log` | account | `activity` | anonymised | The site's security record stays; the account id, email and name in it become "erased user". IP addresses stay until `AUDIT_LOG_RETENTION_DAYS` removes the entries |
| `privacy_request` | account | `privacyRequests` | kept | The record of each export and erasure (counts only); the email is removed, the keyed hash stays |
| `api_key` | account | `apiKeys` | erased | Name, scopes, dates; never the key |
| `seo_mcp_grants` | account | `assistantConnections` | erased | AI assistants allowed to use the site; their codes and tokens go with them |
| `lab_runner` | account | — | anonymised | The Lab runner record stays (D-404); who registered it is cleared |
| `lab_target` | account | — | anonymised | Lab execution targets stay (D-406); who added or changed one is cleared |
| `author_profile` | account | `authorProfile` | erased | The public author page |
| `author_experience` | account | `authorExperiences` | erased | Experiences the author approved for AI drafts (D-388); rows where the person only approved or revoked another author's experience stay, unlinked |
| `post` | account | `posts` | kept | The site's content. An account that owns posts cannot be erased until they are reassigned or deleted |
| `revision` | account | — | anonymised | Post and page history stays, without the author link |
| `autosave` | account | — | erased | Unsaved editor work |
| `preview` | account | — | erased | Short-lived preview links |
| `media` | account | — | anonymised | Library files are site content; the uploader is cleared |
| `site_image` | account | — | anonymised | Site images stay; who pushed them is cleared |
| `image_generation` | account | — | anonymised | Generated media stays; who asked is cleared |
| `media_generation_job` | account | — | anonymised | Generation requests stay; who asked is cleared |
| `media_alt_run` | account | — | anonymised | Bulk AI alt-text runs stay; who started them is cleared |
| `media_alt_suggestion` | account | — | anonymised | AI alt-text suggestions stay; who requested or reviewed them is cleared |
| `content_export` | account | — | anonymised | Content exports with media files stay in the history; who made them is cleared |
| `seo_editorial_calendar` | account | — | anonymised | Calendar entries stay; owner, scheduler, publication approver (and its label) and a pending publish request's person (D-192; the request is then withdrawn) are cleared |
| `seo_publication_audit` | account | — | anonymised | The append-only publishing record (D-354) stays; who acted, their account id and their address in the detail become "erased user" (its trigger allows only that change: since D-383, one address at a time, named by the erasure in `moks.erased_address`; swapping an address is refused) |
| `seo_drafts` | account | — | anonymised | Agent drafts stay; who decided becomes "erased user" |
| `seo_draft_approvals` | account | — | anonymised | Approvals stay; who approved becomes "erased user" |
| `seo_reports` | account | — | anonymised | Reports stay; who created them becomes "erased user" |
| `seo_report_deliveries` | email | — | anonymised | Report emails stay in the history; the address becomes "erased user" |
| `comment` | account | `comments` | anonymised | Comments stay so threads remain readable, signed "Former member"; `user_id` and the composer key are cleared |
| `comment_like` | account | `commentLikes` | erased | Likes |
| `comment_report` | account | `commentReports` | erased | Reports the person made |
| `contact_message` | email | `messages` | erased | Contact messages and hire-me enquiries from the address |
| `cal_booking` | email | `bookings` | anonymised | The time slot stays; name, email, time zone, notes, location and title are cleared |
| `hire_payment` | email | `payments` | kept | Payment records, kept for tax and accounting with the name and email they were made under; listed to the person |
| `invoice` | email | `invoices` | kept | Invoices, kept for tax law (a sent invoice cannot change); listed to the person |
| `practice_profile` | account | `practice.profile` | erased | Python practice preferences, public name, XP |
| `practice_progress` | account | `practice.progress` | erased | Progress and draft code |
| `practice_skill` | account | `practice.skills` | erased | Skill counters |
| `practice_session` | account | `practice.sessions` | erased | Practice sessions |
| `practice_submission` | account | `practice.submissions` | erased | Submitted code and results |
| `practice_bookmark` | account | `practice.bookmarks` | erased | Bookmarks |
| `practice_note` | account | `practice.notes` | erased | Notes |
| `practice_achievement` | account | `practice.achievements` | erased | Badges |
| `practice_activity_event` | account | `practice.activity` | erased | Activity history |
| `practice_ai_usage` | account | `practice.aiUsage` | anonymised | AI tutor tokens and cost (never prompts); kept for cost reporting without the account |

**Who did what on site records.** Text columns that name a staff member on the site's own records (`created_by`,
`updated_by`, `decided_by`, `actor`, `author`…, `ATTRIBUTION_COLUMN`) are kept; where one holds the erased person's
email address or account id, the erasure replaces it with "erased user" (found from the database catalogue at run
time, so a new such column is covered without a change here).

**Not linked to a person, so nothing to export or erase:** Ask the Blog questions (stored without an account or
address: only a daily-rotating hash of the IP, for `ASK_BLOG_RETENTION_DAYS`), and page views and analytics (counted
per page).

**Newsletter and browser notifications (D-187).** Newsletter addresses are kept in Mailchimp, not in this database:
a person unsubscribes with the link in any newsletter email, and a request to export or erase them is handled in
Mailchimp (Audience → the contact → Delete permanently). Browser notification subscriptions (`push_subscription`)
hold only the browser's push endpoint and keys, with no account, address or IP, so they are not linked to a person;
the reader turns them off with the same button or in the browser.

## Known limits

- **Backups.** Backups made before an erasure still hold the data until they are rotated out. Restoring one brings
  the account back; Admin → Privacy requests then flags it ("exists again"), and the erasure must be run again. The
  person's confirmation email says this.
- **Admin → Users → Delete** is unchanged: it deletes the account and, through the foreign key, its comments (and the
  replies to them). For a person's request, use Privacy requests → Erase, which keeps comments anonymised.
- Matching by email uses the account's current address. Records filed under an older address (the site has no
  email change) or a different spelling are found only by that address: export or erase it separately.
- The comment body itself is kept as written; if it names the person, an admin can still hide or remove it in
  Comments.
