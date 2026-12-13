## D-195 Topics added by hand are validated; every invalid topic is kept; a person's valid topic is drafted at once (KAN-34, 2026-12-13)

- **Asked.** The owner (Jira KAN-34): a topic added by hand is validated, and an invalid one goes to an invalid
  category; the hourly topic finder keeps every invalid topic there for tracking; an admin can review and edit an
  invalid topic and make it valid; once a topic is validated, drafting starts.
- **Add an item validates first.** `POST /api/admin/seo/calendar` no longer writes the calendar. `addManualTopic`
  (`lib/editorial/topic-flows.ts`) stores a topic in `seo_topic_candidates` (source `manual`; the date, time, category,
  keyword and notes the person chose in `signals.manual`) and the route starts `validate_calendar_topic_flow` for it.
  A title that repeats an open calendar entry or an article from the last year is invalid at once (no model call). A
  title already among the topics is refused (409) with where it is. When the agent cannot start validation, the next
  validation run takes the topic. The form's button says "Add and validate".
- **Finder keeps its invalid topics.** `saveCandidates` used to only count the topics it dropped before validation
  (repeats of the calendar or a recent article; topics the site already covers). They are now stored as `rejected` /
  `invalid` with the reason (`validation.checks[0].key` `duplicate` or `site_covered`), so they show under Topics →
  Invalid topics; seen again, the same topic's `seen_count` moves. Topics the validator rejects were already kept.
- **Edit an invalid topic.** Topics → Edit (`TopicEditor`, action `edit` on `/api/admin/editorial/topics/{id}`) on any
  topic not on the calendar: new title and description, then Save and validate again (back to new and validated now),
  Save and mark valid (as Add anyway, with an optional reason), or Save. The words it was found with are kept once in
  `signals.edited.original`; the validator's improved title and description are cleared.
- **A person's valid topic is drafted now.** When a topic a person added or edited is stored valid, the result callback
  starts `schedule_topic_flow` for just those topics (not left to the hourly run's cap). Scheduling keeps the person's
  title (not the validator's improved one), category (never refused by Topic ranking → allowed categories), keyword and
  notes, and the chosen date: with a time, that moment; with a date only, the first free publishing slot from that day.
  Its calendar entry (and one a person vouched for) is drafted at once even with Research first off, as Add an item
  always did. Discovered topics are unchanged: valid → the ranking run → drafted per D-179.
- **Publishing.** A hand-added topic's calendar entry now has a validated topic (`brief.topic.candidateId`), so the
  D-181 "topic validated" requirement holds without Mark topic validated.
- **Not changed.** The assistant tool `add_calendar_topic` (MCP) and Keywords → Draft new article still write the
  calendar directly. No migration.
