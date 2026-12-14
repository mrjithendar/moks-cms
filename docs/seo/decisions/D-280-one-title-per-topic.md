## D-280 One title per topic: a person's title as written, 110 characters everywhere (KAN-118, 2026-12-14)

- **Context.** One topic showed up to four titles: Topics showed the validator's `improved_title` for every topic,
  Calendar the person's title (D-196), and the post either the drafting crew's rewording ("… and proof arm64 runs")
  or the calendar title cut at 110 characters mid-word (`createDraftFromItem` sliced it). Topics and calendar items took
  200 characters; posts take 110.
- **Decision 1 (owner): a person's title wins everywhere.** A topic a person added or edited keeps its title as written
  on Topics, Calendar and the post (D-196). The validator's improved title shows only as "Suggested title" under
  Details. A discovered topic keeps using the improved title. Once a topic is on the calendar, Topics shows the
  calendar item's title, which follows the post's.
- **Decision 2 (owner): the crew may not reword a person's title, enforced in code.** The calendar brief carries
  `titleFixed` (item source manual, `brief.titleFixed`, or a person's topic). `draft_topic_flow`'s `check_document`
  keeps the brief's title (and a slug from it) whatever the writer returns, and adds the writer's title as an
  editor_note "Suggested title: …", which asks nothing and blocks nothing. The web handoff (`handOffToCms`) applies the
  same rule on its own: for a person's title the post keeps the item's title and the crew's goes into the draft's notes.
- **Decision 3: Calendar follows the post.** When a post's title changes (the crew's title for a discovered topic, or
  an editor's edit), `updatePost` sets the calendar item's title to it; a person's edit also marks it `titleFixed`, so
  a later Regenerate keeps it. A calendar item that already has its article refuses a title change ("change the title
  in the post editor, and the calendar follows it"); before that, a person's new title is stored and marked fixed.
- **Decision 4 (owner): 110 characters on every entry point, never cut silently.** Calendar → Add an item, Topics →
  Edit, the calendar item's title field, the topic and calendar APIs and the MCP tools (`add_calendar_topic`,
  `update_calendar_topic`) refuse a longer title with "Titles can be at most 110 characters (you have N)". The forms
  count characters as you type and never cut a paste. A title stored before the limit may stay while other fields
  change.
- **Over-long titles already stored.** Scheduling and `createDraftFromItem` fit them at a word (`fitTitle`, never
  mid-word); the item takes the fitted title so Calendar and the post agree, keeps the words as written in
  `brief.originalTitle`, and its history records "shortened at a word".
- **Data (0092).** The BuildKit post (calendar a3ca1c5b) goes back to the person's title its item and topic still hold,
  guarded on the exact crew title and draft status. The Keycloak topic's title as written is 120 characters, so no
  title can be chosen for it without the owner: its post keeps the crew's title until the owner edits it in the post
  editor (the calendar item then follows).
