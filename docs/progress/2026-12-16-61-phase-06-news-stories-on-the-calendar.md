## Phase 06 follow-up: a news job's story on the Calendar (2026-12-16)

Two items the Phase 05 change (D-353, news stories take the same path) left for scheduling.

- **What changed.** When schedule_topic_flow schedules a topic that a news job made, its calendar entry records the
  job (`brief.newsJob`: job, name, output). A news post (the job's output is news, so the topic is time-sensitive)
  takes the source `news`, shown as News desk in the Calendar's Source filter; before, it showed as Topic discovery.
  An "article" job's story keeps the source `discovery`, because the source `news` would make it time-sensitive
  (`isTimeSensitive`) and move it ahead of evergreen work. The job's author, when that author slug is an admin or an
  author here (the news desk's own rule, now one function `newsAuthorUserId`), owns the entry; the editorial tick and
  the drafting after scheduling already write the draft as the entry's owner (`automationActor`). Topics from topic
  discovery and topics added by hand are unchanged.
- **Files.** `src/lib/editorial/topic-flows.ts`, `src/lib/editorial/news-topics.ts` (`newsJobOf`,
  `newsAuthorUserId`), `src/lib/news/callbacks.ts` (desk drafts use `newsAuthorUserId`), `src/lib/seo-intel/calendar.ts`
  (`createItemWithMeta` takes an owner), `src/lib/user-guide.ts`; tests `tests/editorial-topic-flows.test.ts`.
- **Tests.** A news post shows as News desk and its author owns it (and the automation acts as that owner); an article
  job's story stays a discovery topic, and an author slug that is not an admin or author leaves no owner; a discovery
  topic is unchanged. No migration: `owner_id` exists since 0011.
- **Rollback.** Revert the commit. Entries already made keep their source and owner; both can be changed by hand.
