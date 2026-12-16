## D-363 The article index has two write paths: the change queue and one full rebuild (Phase 13 follow-up, 2026-12-16)

- **Why.** The Phase 01 audit (G-DUP-1, backlog row 26) found five paths into moks-rag's `cms_content`, added one per
  feature: the web app's post change queue (`rag_sync` jobs), publish_flow's `reindex` step, the weekly
  `reindex_flow` (which queued every post), `rag_reindex_flow` (which syncs every post one at a time with a run log)
  and `rag_sync_flow` (which drains the queue). Two of them did the same job twice: a publish is a committed post
  change, which already queues the post's sync (`lib/posts.ts` afterChange), so publish_flow queued it a second time;
  and there were two full rebuilds with different behaviour (one queued blindly and reported only counts, the other
  synced each post, reported on each and handed the rest to the queue when rag-api stopped answering).
- **What changed.**
  1. *Every change goes through the queue.* Unchanged: `queueRagSync` after each committed post change, drained by
     `rag_sync_flow` (D-171) or the web scheduler. publish_flow's `reindex` step is gone; `schedule_measure` follows
     `submit_search`. `PublishState.reindex` stays (always empty) so old runs still read.
  2. *One full rebuild.* `seo-agent/app/flows/rag_reindex.py` holds it (`FullRebuild`: plan → index → remove →
     finish). `rag_reindex_flow` and `reindex_flow` both run it, each declaring the same four steps (CrewAI registers
     only steps defined on the concrete class). `reindex_flow` keeps its name and inputs, so the site's weekly index
     pipeline, the Reindex button (`POST /api/admin/seo/agent/reindex`) and saved schedules keep working: its
     `article_ids` now limits the run to those posts (the plan, `GET /rag/posts`, carries each post's `postId`; an
     older web app without it gets every post, as before), and `full` and `force` still change nothing.
  3. *The agent no longer queues posts itself.* `MoksRagIndex.reindex`, `Container.reindex` and `Deps.reindex` are
     removed. A rebuild that changed the collection calls `MoksRagIndex.changed()`, which drops Ask the Blog's cached
     answers; before, only the queue-everything path did, and `rag_reindex_flow` never did.
  4. Without the SEO agent, Reindex all posts still queues one job per post (`queueRagReindex`), the only rebuild
     such a site has.
- **What did not change.** The writer: every path ends in the web app's `syncPost` with its own token; the agent's
  moks-rag client still cannot write `cms_content`. `POST /rag/posts/queue` stays: the rebuild hands the posts it
  could not send to the queue when rag-api stops answering. No migration, no schedule change, no new route.
- **Trade-off.** The weekly run now syncs each post in the run (an unchanged post comes back from rag-api at once)
  instead of handing all of them to the background queue, so it takes longer but says what happened to each post and
  fails when one is refused, where before it reported success after queueing.
- **Rollback.** Revert the pull request. Nothing stored changes shape: the plan's extra `postId` field is ignored by
  an older agent.
