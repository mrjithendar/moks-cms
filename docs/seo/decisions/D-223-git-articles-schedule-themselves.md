## D-223 Articles pushed from Git schedule themselves; the crew never drafts them (2026-12-13)

- **Problem.** D-199 made a pushed article wait for a person twice: "Ready for review" needed an approval, and
  `schedule_origin = 'person'` meant only a person's Schedule published it. The owner's process: a pushed article is
  validated (images and diagrams added where needed), scheduled, and published at that time; if validation fails it
  is listed as Validation failed (D-222). The crew must never write a draft for it.
- **Decision (owner, 2026-12-13).**
  - When every mandatory check passes, a Git item goes straight to `content_validated` (no Ready for review, no
    approval) and the same tick schedules it in the earliest free slot of the owner's times and limits
    (`scheduleAutomatically`), **whatever the publishing policy**. Other items keep the policy (today "approval").
  - Publication eligibility requirement 5 (a person's approval) and the publish gate's approval check do not apply to
    Git items: the author's push is the approval. Every other requirement still does (validated topic, checks, visual
    audit, due time, one publication).
  - The emergency pause stops it, and a person's own Schedule/Unschedule (`schedule_origin` person) still wins.
  - `enterCalendar` no longer sets `schedule_origin = 'person'`; migration 0091 clears it on existing Git items no person
    scheduled (`scheduled_by` null).
  - The crew never writes or rewrites a Git article: `draftNewArticle`, `improveCalendarDraft` and `startDrafting`
    refuse (409), and Calendar/Topics hide Generate and Regenerate for Git items. A change is made in the repository.
- **Replaces** D-199's "schedule_origin person" and "a person approves it in Ready for review" for Git items.
