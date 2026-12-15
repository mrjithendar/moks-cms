## Admin redesign clean-up: one place for who receives the editorial emails (Phase 8, 2026-12-15)

- The Phase 1 plan listed the notification recipients as a duplicate: the report recipients were edited in Editorial
  Settings → Reports, the draft digest recipients in AI & drafts, and Sender & notifications only counted them.
- Both lists are now edited in one form, Settings → Email & notifications → Sender & notifications ("Who receives the
  editorial emails", `NotificationRecipientsForm`). Reports and AI & drafts show the lists read only with a link and
  keep their on/off switches (`MOVED_FIELDS` in `settings-meta.ts`).
- The settings save accepts a dotted path in `only` (`reports.recipients`), and saving a whole Editorial area keeps the
  stored lists, so a page loaded earlier cannot overwrite them. The SEO overview's set-up step, the stuck-items card,
  the user guide and the set-up docs point to the new place.
- Saved lists are unchanged: same setting, same fields. No migration, no address change. Tests:
  `tests/notification-recipients-home.test.tsx`. Manual step after merge: none.
