## Admin pages answer quickly again: no LiteLLM check, badge count or row preload on every click (fix, 2026-12-15)

- Reported: every admin page "only loading", the Posts status filters doing nothing for seconds, Calendar → Discovery
  "last 24 hours" taking 7 seconds, Planner clicks slow. The public site, database and flows answered normally.
- Causes found in the code (pod metrics were not reachable from where this was written, so the share of each is
  inferred, not measured):
  - Every page of the Calendar, SEO and AI groups rendered `LlmBudgetBanner`, which asked the SEO agent's
    GET /llm-status (five LiteLLM requests in a row) without any cache and held the whole page up to 1.5 s for it,
    inside the same Suspense boundary as the page. Every preload of such a page asked again, so the admin's own
    navigation kept the agent and LiteLLM busy.
  - Long lists (Posts rows, Calendar rows, Planner items, Discovery runs) let Next preload a page for every visible
    link. Each preload renders the admin layout on the server: a session lookup and four badge counts, so a list of
    25 rows meant over a hundred database queries against a pool of five per pod, and the click itself waited
    behind them.
  - A Calendar page looked the session up three times (admin layout, route group layout, page).
- Changes:
  - `src/lib/seo-agent/llm-status-cache.ts` (new): the banner's answer is kept a minute per process; an older answer
    is served at once while one refresh runs; concurrent pages share one request; a failure is kept for the minute.
    `src/components/seo/LlmBudgetBanner.tsx` uses it; `src/app/admin/(growth)/layout.tsx` streams the banner in its
    own `<Suspense fallback={null}>`, so the page never waits for it.
  - `src/lib/admin-badges.ts` (new): the menu's badges (comments, messages, review queue) are counted once per
    10 seconds per process and shared by concurrent requests; `src/app/admin/layout.tsx` uses it.
  - `src/lib/session.ts`: `getSessionUser` is wrapped in React's `cache`, one lookup per request.
  - `prefetch={false}` on the row and pager links of `src/app/admin/posts/BulkPosts.tsx`,
    `src/app/admin/posts/page.tsx` (status filters, pager), `src/app/admin/(growth)/calendar/page.tsx`,
    `src/components/editorial/workspace/WeeklyPlanner.tsx` and `src/components/editorial/DiscoveryActivity.tsx`.
    The menu keeps its preloads (few links, now cheap).
- Tests: `tests/admin-speed.test.ts` (new). Commands were run by CI on the pull request (no local install).
- Open: if pages stay slow after this release, the next things to look at are the web pods' CPU and the database
  pool (`DATABASE_POOL_MAX`, default 5) in namespace `jithendar`.
- Manual steps after merge: none.
