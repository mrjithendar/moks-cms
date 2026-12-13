## D-220 Topics and articles share the trash (2026-12-13, KAN-106)

- **Problem.** A topic, its calendar item and its article lived separate lives. Trashing a post left its topic
  "Scheduled" and its item on the calendar; deleting the post for good left the topic behind. Deleting a topic
  (D-213) deleted it outright, closed its drafts, trashed only a post that was never live and refused a published one.
- **Decision.**
  1. **Post → Trash** (editor, Calendar → Delete, Topics → Delete): the post's calendar items go to the trash
     (status dropped, `trashed_at`, their status, pipeline state, date and time kept in `trashed_state`) and their
     topics go to the trash (status `trashed`, the old status kept in `trashed_status`). A post the calendar scheduled
     goes back to draft first, so a restore never publishes it by surprise.
  2. **Post → Restore**: items and topics come back as they were (history step "restored").
  3. **Post → Delete forever**: the items stay dropped and leave the trash, and the topics become `deleted` (discovery
     still never brings them back).
  4. **Topics → Delete** and **Calendar → Delete** move the topic, its item and its article (draft or published; a
     published article leaves the site until restored) to the trash. Drafts are not closed: they come back with the
     topic. A topic with nothing written goes to the trash on its own.
  5. **Topics → More → Trash** lists them, with **Restore** and **Delete forever** (with its article). All leaves the
     trash out. Bulk Delete applies to every topic not already in the trash.
  6. `trashPost`, `restorePost` and `deletePostPermanently` stay the only ways a post is trashed, restored or deleted;
     they call the hooks in `src/lib/editorial/trash.ts` (a guard test checks this).
- **Not changed.** No alert when a planned date passes (owner: not needed). Archive (published topics) works as before.
- **Migration** 0090 (`trashed_at`, `trashed_status`, status `trashed`; calendar `trashed_at`, `trashed_state`);
  rollback `src/db/rollback/0090_topic_post_trash.down.sql` (manual).
