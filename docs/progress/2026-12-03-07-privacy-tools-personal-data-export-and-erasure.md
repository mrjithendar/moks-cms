## Privacy tools: personal-data export and erasure (2026-12-03, owner plan P19, D-139)

- **What changed.** (1) Account settings has **Your data** (download everything the site stores about you as one JSON
  file) and **Delete your account** (needs a sign-in within the last hour and working email; a signed link, valid 24
  hours and once, opens `/account/delete`, which shows what is erased, anonymised and kept and deletes only on its
  button; without email the page says so and offers no button). (2) **Users → Privacy requests** (`/admin/privacy`):
  export or erase by email address (erase: review, type the address again, recent sign-in), and the list of every
  export and erasure with status; flags an erased account that a restored backup brought back. (3) Erasure deletes the
  account and personal data, **anonymises comments** (`comment.user_id` nullable, shown as "Former member"), keeps
  **invoices and payments** (listed to the person before and after), clears attendee details from bookings, replaces
  the address in the audit log and staff attribution columns with "erased user", refuses the last admin and accounts
  that own posts. (4) One **inventory** of every table that holds personal data (`src/lib/privacy/inventory.ts`, also in
  docs/PRIVACY.md) with a test that fails on an unclassified `user_id`/email column or foreign key to `user`. (5) Every
  request and completion is audited (`privacy.*`, counts only) and recorded in `privacy_request`; exported data is
  never stored. The Practice export is reused (`exportPracticeData`, now with `audit: false` for this caller).
- **Files.** New: `src/lib/privacy/{inventory,service,tokens,http}.ts`, `src/app/api/account/export/route.ts`,
  `src/app/api/admin/privacy/export/route.ts`, `src/app/account/delete/{page,ConfirmDeletion}.tsx`,
  `src/app/account/settings/PrivacyControls.tsx`, `src/app/admin/privacy/{page,PrivacyTools,actions}.tsx|ts`,
  `src/components/privacy/download.ts`, migration `0052_privacy_requests.sql` (+ rollback), `docs/PRIVACY.md`,
  `tests/privacy.test.ts`, `tests/privacy-inventory.test.ts`. Changed: `src/db/schema.ts` (`privacyRequest`,
  `comment.userId` nullable), `src/lib/comments.ts` and `src/lib/dashboard.ts` (left joins, "Former member"),
  `src/app/account/{actions.ts,settings/page.tsx}`, `src/app/login/page.tsx` (re-auth wording),
  `src/app/admin/layout.tsx`, `src/lib/admin-menu.ts`, `src/lib/audit.ts` (severities), `src/lib/audit-query.ts`
  ("Users & roles" includes `privacy.`), `src/lib/backup/catalog.ts` (`privacy_request` append), `src/lib/users.ts`
  (`endSessions` exported), `src/lib/profile.ts` (`deleteOwnAvatar` exported), `src/lib/practice/profile.ts`,
  `src/lib/user-guide.ts` (Privacy requests, Personal data: export and deletion, FAQ), `tests/backup-catalog.test.ts`.
  Docs: docs/PRIVACY.md (new), D-139, ADMIN_MENU, AUTH, COMMENTS, EMAIL, BACKUPS.
- **Commands (local, Node 26).** `vitest run --maxWorkers=3`: 154 files passed, 1 skipped; 1,696 tests passed, 1
  skipped (new: `tests/privacy.test.ts`, `tests/privacy-inventory.test.ts`). `npm run lint`: 0 errors (master's 6
  warnings). `npm run typecheck`: passes. `npm run build` not run locally (CI's image job builds it). Not tried
  against a real email provider or the cluster.
- **Not done / differs.** Admin → Users → Delete is unchanged (it still deletes the account's comments through the
  foreign key); the guide sends people's requests to Privacy requests. A restore of an older backup brings an erased
  account back (flagged on the page; erase again): the restore does not re-erase on its own. Ask the Blog questions
  are not stored per person, so they are neither exported nor erased (said in the export and the docs).
- **Manual steps.** None required: the migration runs at start-up. Email must be configured for people to delete their
  own accounts (otherwise Account settings says it cannot, and admins can still erase from Privacy requests).
