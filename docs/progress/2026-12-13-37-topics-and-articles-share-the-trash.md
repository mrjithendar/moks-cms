## Topics and articles share the trash (D-220, KAN-106, 2026-12-13)

- `src/lib/editorial/trash.ts`: post hooks (trashed, restored, deleted forever) and Topics/Calendar actions (trash,
  restore, delete forever) for a topic, its calendar item and its article.
- `src/lib/posts.ts`: `trashPost`, `restorePost`, `deletePostPermanently` call the hooks.
- `src/lib/editorial/calendar-delete.ts`, `src/lib/editorial/topic-lifecycle.ts` (`deleteTopic`, stage and filter
  Trash), topics routes (`untrash`, `delete_forever`), Topics page buttons, Calendar confirm texts.
- `src/lib/seo-intel/calendar.ts`: reconcile keeps a trashed item's post link.
- Migration 0090 + rollback.
- Tests: `tests/editorial-trash.test.ts`, `tests/editorial-topic-lifecycle.test.ts`, `tests/seo-intel-cms.test.ts`.
