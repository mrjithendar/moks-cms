## D-291 Published posts have their lab-verified commands run again every week, one post at a time (2026-12-14, KAN-131)

- **Context.** A command in a published article can stop working after publication (a tool's new release drops a flag,
  a chart moves, an API changes). The lab checked it once, before publishing; nothing checked it again. Owner decision,
  2026-12-14 (KAN-131, epic KAN-124): re-run the lab-verified commands of each published post once a week, one post
  at a time, spread across the week; a break flags the live post and lists it in Needs attention; no LLM, only cluster
  time; a manual Re-verify button per post.
- **Which commands.** The lab recordings of the post's latest calendar draft (`seo_drafts.document.lab_evidence`,
  D-202): the `verify` entries (the article's marked commands, not the writer's capture_output calls) that exited 0,
  once per mode and command, and only while the command's first line is still in the live post's text. They run again
  exactly as they passed (same mode, same command). Articles pushed from Git now keep their recordings too: the Git lab
  report (`/git-lab/report`) takes `evidence` and stores it as `document.lab_evidence`. Posts published before this
  change have recordings only if they came through draft_topic_flow's lab step.
- **Flow.** `reverify_published_flow` (seo-agent/app/flows/reverify.py, a flow like any other, D-176: SPECS,
  CRON_FLOWS, one site-wide target, `max_concurrent=1`, no credentials, not retried). It asks
  `POST /editorial/reverify/next`, runs the commands one after the other through the same lab endpoint as
  draft_topic_flow (so the lab's own slot limits, start waits and failover apply), sends
  `POST /editorial/reverify/report`, and asks again until no post is handed out.
- **Schedule and spread.** Built-in schedule `reverify-published-posts` (migration 0094), cron `17 * * * *`: the flow
  only looks every hour. The web app (lib/editorial/reverify.ts `pickNext`) decides: a post is due a week after its
  last check (never checked: due now, oldest first after that); at most one due post per slot, the slots being a week
  split over the N posts with commands, counted from the last scheduled claim (84 posts: one every 2 hours). So at
  most one post runs at a time and the posts are spread across the week. With more than 168 such posts the hourly look
  is the limit and a round takes longer than a week; the owner can make the schedule more frequent in Schedules.
- **Outcomes.** Per command: `passed` (exit 0), `broken` (it ran and failed), `unchecked` (refused, a missing tool, a
  read-only path, no emulator, no pod, no answer, the lab down: says nothing about the article, as in lab_verify). The
  post's verdict is `broken` if any command broke, else `passed` if any passed; a check that ran nothing keeps an earlier
  break and its results.
- **On a break.** Table `seo_post_reverify` (migration 0094, one row per post: verdict, results, run holding it,
  request) holds it. The Calendar's Needs attention (D-212) gets a row "N live posts have commands that passed the lab
  before and fail now" with each post and its first broken command, linking to the editor. The editor of a published
  post shows **Lab re-verification** (status, what broke) for admins. The live post is never changed, unpublished or
  re-validated; the draft's fact-check flags are not touched (they would block the content checks).
- **Re-verify.** `POST /api/admin/posts/{id}/reverify` (admins, audited `post.reverify`): the post is handed out before
  any due post and the flow is started under the person's name; if a run is going it takes the post before it ends,
  and if the agent does not start, the post is first in line for the next hourly run. A post with no command left to
  run has its row (and so any flag) removed. The next check that passes clears a break.
- **Claims.** `next` claims the post with a conditional upsert (`run_id is null`). A claim whose run is no longer
  queued, running or retrying is let go at the next `next`, and the post is due again.
- **Logs (D-274 style).** One plain-English line per step with an `event`: `reverify_started` (post, path, how many
  commands, why it is due), `reverify_command` (`Command 2 of 3 (sandbox) \`…\` broke: exit 1: …`),
  `reverify_finished` (counts, and that the live post is flagged and stays as it is), `reverify_nothing_due` (why, e.g.
  "the next post is due in 1 h 10 min: one every 2 h …"), `reverify_lab_off`. The lab run's `purpose` says
  "re-verifying command N of the live post P in flow run R".
- **Not in this change.** KAN-125/KAN-126 (open while this was built) add per-block markers and a shared shell session.
  Once a post's blocks depend on each other (captured values, a server in the background), running them one by one can
  break a command that needs an earlier block; the flow should then send the post's blocks as one session. No Mark
  fixed for a break: fix the article and Re-verify.
