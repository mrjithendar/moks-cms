## The public site stays in the page cache, draft saves stop clearing it, Flows stops waiting on the agent (fix, 2026-12-15)

**Before:** Admin → System → Request load showed a web pod spending most of its first minutes at 85-106% CPU with an
event-loop delay of 0.5-2 s (worst 16 s), rendering article pages: 168 article renders in about six minutes at
1.45 s each (p95 3.9 s, 8 queries). Admin → Cache showed why: the ISR page cache held 72 pages in 63.6 of its 64 MB and
served 38% of lookups, so the warm-up (lib/warm.ts, ~280 pages per pod) evicted its own work and visitors and crawlers
kept getting fresh renders. Every admin click on that pod queued behind them. Separately, every post save, drafts
included (people and the agents, many an hour), cleared the content and page caches on every replica, which starts a
full re-render of the site; and Admin → Flows asked the SEO agent for its catalogue on every visit (up to 8 s) and
rewrote one row per flow.

**After:** the page cache defaults to 256 MB (`PAGE_CACHE_MAX_MB`), enough for the whole site. Only post changes
readers can be shown (published, scheduled, or review in a preview deployment, before or after the save) clear the
caches. The agent's flow and crew catalogues are kept a minute per process and then refreshed in the background, and
Flows syncs them into the catalogue only when the list changed. Request load and Cache name the pod instead of the
listen address 0.0.0.0.

**How:** `cache-handler.mjs` and `src/lib/cache-admin.ts` default; `readerRelevant()` in `src/lib/posts.ts` gates
`invalidateContent()` in `afterChange`; `src/lib/crewai/catalogue.ts` (`remembered`, `syncAgentFlows`);
`src/lib/pod-name.ts`. Tests: tests/posts.test.ts, tests/admin-speed.test.ts.

**Open / manual:** watch the pods' memory on Request load after the release (RSS was 0.7-1.0 GB with a full 64 MB
cache, limit 1.5 GB); set `PAGE_CACHE_MAX_MB` lower on the Deployment if it climbs past ~1.3 GB.
