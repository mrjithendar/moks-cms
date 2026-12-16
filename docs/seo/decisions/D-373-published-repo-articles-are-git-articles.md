## D-373 Published articles from the site's repository count as Git articles (owner's request, 2026-12-16)

- **Why.** The owner asked that every article in jithendar.com's repository show under Source = GitHub in the
  Editorial Calendar ("all the article are in this only and what ever there make source github"). After D-369 and
  D-371 only drafts did: a published post sent as a file answered `exists` (create mode) or `skipped` (normal push)
  and was given no calendar item, so 90 of the repository's 127 articles were missing from the count.
- **What changed.** A push of a file whose post is **published** now records it as a Git article
  (`recordPublishedGitItem` in `src/lib/editorial/git-import.ts`), in create mode, in a normal push that leaves the
  live post alone, and in an unchanged push:
  - with no live calendar item, it gets one straight at **Published**: source `git`, fingerprint
    `git:<collection>/<slug>`, `published_at` copied from the post, `brief.git_recorded = published_push`, one
    `published` event. No draft row, no flow, no images, no lab check, no publish rights: nothing is spent;
  - with a live calendar item from another source (an editorial or discovery article), that item is retagged
    `source = git` with `brief.git_recorded = retagged` and `brief.source_before` keeping where it came from, plus
    one event. Its state and history are unchanged.
  - The post itself is never written: version, body, status and publication date stay as they are.
- **Scheduled and archived posts are left out.** Only a published post is the site's history; a scheduled one belongs
  to whoever scheduled it.
- **Not sent to the connected calendar.** An item recorded at Published is history, not a plan, so
  `src/lib/calendars/sync.ts` adds no event for `git_recorded = published_push` (the owner keeps site topics out of
  Google Calendar).
- **How it is run.** One run of jithendar.com's content workflow in create mode (`--all-posts --create-only`) records
  every published article. Later pushes keep it true.
- **Rollback.** Revert the pull request. Items it made can be removed with
  `delete from seo_calendar_events where calendar_id in (select id from seo_editorial_calendar where brief ->> 'git_recorded' = 'published_push');`
  then `delete from seo_editorial_calendar where brief ->> 'git_recorded' = 'published_push';`. A retagged item is put
  back with `update seo_editorial_calendar set brief = (brief - 'git_recorded' - 'source_before') || jsonb_build_object('source', brief ->> 'source_before') where brief ->> 'git_recorded' = 'retagged';`.
