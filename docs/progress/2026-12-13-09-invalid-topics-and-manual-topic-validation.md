## Invalid topics and manual topic validation (D-196, KAN-34, 2026-12-13)

- `lib/editorial/topic-flows.ts`: `addManualTopic`, `editTopic`, `manualOf` / `personsTopic` / `chosenByPerson`;
  validation results start `schedule_topic_flow` for a person's valid topics; scheduling keeps their date, title,
  category, keyword and notes, and drafts their entries.
- `lib/editorial/discovery.ts`: topics dropped before validation are kept as rejected / invalid with the reason.
- `POST /api/admin/seo/calendar` validates first; `/api/admin/editorial/topics/{id}` action `edit`.
- UI: Topics → "Invalid topics" tab label, Edit panel (`components/editorial/TopicEditor.tsx`), "Added by hand"
  source; Add an item → "Add and validate" with the server's message.
- Tests: `editorial-topic-flows` (5 new), `editorial-discovery` (drops kept), `seo-intel-api` (manual add).
