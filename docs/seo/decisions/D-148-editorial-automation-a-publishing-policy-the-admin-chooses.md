## D-148 Editorial automation: a publishing policy the admin chooses, an emergency pause, pipeline states and limits (2026-12-04)

- **Why.** The owner's brief "AI-powered editorial calendar and automated news publishing" (2026-12-04) asks for an
  end-to-end pipeline that may publish on its own, but only under a policy the administrator explicitly chooses. Since
  #273 (2026-12-03) every dated calendar item already scheduled itself as soon as its draft landed
  (`handoff.ts` → `autoScheduleReadyItem`), before its cover existed, with no policy, no pause, no limits and no
  decision recorded. It contradicted D-94 and AGENTS.md rule 10.
- **Decision.**
  - **Publishing policy** (`setting` key `editorial_automation`, Settings → Editorial calendar → Publishing and
    scheduling):
    - `auto`: the AI publishes, which is the admin's explicit choice;
    - `approval`: a slot is proposed and a person presses Schedule;
    - `drafts`: a validated draft and nothing more;
    - null, never chosen: nothing is scheduled automatically.
    AGENTS.md rule 10 is amended accordingly.
  - **Emergency pause.** Stops automatic scheduling, and the publish tick skips automation-scheduled posts. After Resume
    they are checked again and go out. Posts a person scheduled keep their time.
  - **Pipeline states.** Each item has `seo_editorial_calendar.pipeline_state` (topic_selected … published, plus
    research_failed, generation_failed, image_generation_failed, validation_failed, publish_failed and cancelled) with a
    note. Every change goes to `seo_calendar_events` with its actor (migration 0068).
  - **Who moves items.** The handoff only writes the draft and starts the cover; it moves the item to `article_drafted`.
    The worker's editorial tick (`lib/editorial/pipeline.ts`, database work only) then:
    - waits for the item's image jobs;
    - validates it with the publishing checks (`posts.ts publishIssues`), no fact-check errors and a cover;
    - applies the policy.
  - **Under `auto`:**
    - an item with a planned date (or time-sensitive news) gets the earliest slot the admin's limits allow;
    - the limits are per day, per week, minimum gap and publishing times, all empty by default (empty = no limit), in
      the site's time zone (site.json `timeZone`; the calendar's IST constants now follow it);
    - news that finds no room moves the earliest evergreen item the automation scheduled to its next free slot;
    - undated evergreen items wait for a date.
  - **Who controls a schedule.** `schedule_origin` records it: a person's Schedule or Unschedule makes the item theirs,
    and the automation never schedules it again.
  - **Publishing.** `publishDuePosts` isolates each post. An automation-scheduled post passes a gate first: paused,
    backoff, and the same checks again, so a post that no longer passes goes back to draft with `validation_failed`.
    A publishing error is retried with backoff (1, 2, 4, 8 minutes); after 5 attempts the post returns to draft with
    `publish_failed`. The item follows the moment its post is published.
  - **Preparation lead.** Optional, empty by default. When set, a dated item starts writing that many hours before its
    time; news is always written at once.
  - **News flow.** The flow no longer picks a publish delay (`30 + 15·i` minutes). The web app proposes the slot, and
    `publishDelayMinutes` is accepted and ignored.
  - **Audit.** Every automatic step is audited as `editorial-automation`: `seo.calendar.auto_schedule`,
    `publish_held`, `publish_failed`, and `editorial.pause` / `editorial.resume` / `editorial.settings.update`.
- **Also fixed.**
  - Improve's feedback could exceed new_article_flow's 2,000-character input. It is now built to fit, with the newest
    comments first.
  - A failed kickoff left the draft "writing" forever. It now marks the draft and the item failed.
  - One failing post no longer holds back the other due posts.
- **Not in this decision.** The settings consolidation, topic discovery and ranking, the research gate, in-article images
  and infographics in the pipeline, the calendar views, the SEO feedback loop and the dashboards. They follow as their
  own PRs (plan: editorial automation, 2026-12-04).
