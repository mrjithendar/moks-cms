## D-139 Personal-data export and erasure: one inventory, comments anonymised, tax records kept (owner plan P19, 2026-12-03)

- **Why.** People could delete their Python practice data and download it, but not their account or the rest of what
  the site keeps about them, and an admin had no way to answer "send me / delete my data" without the database.
- **One inventory.** `src/lib/privacy/inventory.ts` lists every table of the whole database (the SEO agent's too) that
  ties rows to a person by account id or email address, with what the export holds and whether an erasure erases,
  anonymises or keeps them. `tests/privacy-inventory.test.ts` reads the migrated catalogue: a new `user_id`, `email`,
  `…_email`, `…_by_id` column or foreign key to `user` fails until it is classified; foreign keys must agree with the
  treatment; docs/PRIVACY.md must list each table. Erasing a person with a row in every table is tested end to end.
- **Comments are anonymised, not deleted** (owner): `comment.user_id` becomes nullable (migration 0052, catalogue-only)
  and the erasure clears it; readers see "Former member". The foreign key stays ON DELETE CASCADE, so Admin → Users →
  Delete keeps its behaviour; the guide points people's requests to Privacy requests instead.
- **Invoices and payments are kept** (tax law) with the name and email they were issued under, and listed to the person
  on the confirmation page and in the email afterwards. Bookings keep their slot, without attendee details. The audit
  log keeps its entries with the email, name and account id replaced ("erased user"); IP addresses stay until
  AUDIT_LOG_RETENTION_DAYS. Staff attribution columns on site records (`created_by`, `decided_by`, `actor`…) get the
  same replacement, found from the catalogue at run time.
- **Re-authentication = a fresh session.** The site signs in with a password, Google or GitHub (no magic links), so the
  one mechanism that covers all three is Better Auth's fresh-session rule already used for connecting sign-in methods:
  a sign-in within the last hour (`FRESH_SESSION_SECONDS`), for the person's request and for an admin's erasure.
- **The confirmation is a signed, expiring, single-use link** (HMAC-SHA256 over request, account and expiry, key derived
  from BETTER_AUTH_SECRET; 24 hours, a security window chosen like a password reset's). It opens a page that shows what
  will happen; only its button deletes, because mail scanners open links. Without working email the account page says
  so and offers no button (rule 8); an admin can still erase.
- **Admin erasure** types the address again, refuses the admin's own account, the only admin and accounts that own
  posts (the existing `deleteUser` rule), and works for an address without an account.
- **Records, not data.** `privacy_request` holds what was asked, by whom, when and counts; exports go straight to the
  browser. The address is cleared when its erasure completes; a keyed hash stays to recognise it later. Backups treat
  the table like the audit log (append). A restore of an older backup brings an erased account back: the admin page
  flags it for a second erasure (re-erasing automatically during a restore was left out: the restore is generic).
