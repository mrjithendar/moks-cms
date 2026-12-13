## D-204 Deleting a calendar item trashes its post and closes its drafts (2026-12-13, KAN-56)

- **Problem.** Delete on an editorial calendar item (single or bulk) only dropped the item. Its post stayed in Posts
  as a draft, a scheduled post went back to draft and stayed, and its open drafts (`seo_drafts`) stayed open. After the
  KAN-45 test the owner had to delete the test post separately.
- **Decision (owner, 2026-12-13).** What belongs to the item goes with it, in `src/lib/editorial/calendar-delete.ts`
  (the calendar DELETE route is its only caller):
  - The item is dropped as before: hidden, its fingerprint kept, so topic discovery does not add it again.
  - Its open drafts (generating, ready for review, failed, scheduled) are rejected with the reason "The calendar item
    was deleted.". A draft still being written is included: the flow writing it is refused when it saves (`saveDraft`
    writes only generating, ready and failed drafts), so nothing lands in a trashed post. A draft already publishing is
    left alone.
  - Its post goes to the trash in Posts (`trashPost`), where it can be restored. A post that is or was live is kept:
    deleting a calendar item never takes an article off the site (remove one from Posts). A post the calendar
    scheduled is put back to draft first, as before; its publish time is still in the future, so it is trashed.
  - The confirm dialogs (item, card, bulk bar) say this. The API answer and the `calendar.delete` audit entry carry
    `trashedPostId`, `keptPostId` and `closedDraftIds`.
- **Guard.** This module is the only editorial code that trashes a post, through `trashPost` once and only after the
  live check; it never publishes, updates or deletes a post for good (tests/seo-intel-cms.test.ts).
- **Not changed.** Deleting a post does not delete its calendar item: the item loses its link and is planned again,
  as before.
