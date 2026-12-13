## Admin settings plan, P5 (first part): the news desk switch is in the admin (2026-11-21, owner request)

- Newsroom → Settings has one switch, "News desk on". The rule (`newsDeskState` in `src/lib/news/schema.ts`, the same
  in the seo-agent's `app/news/config.py`): `NEWS_DESK_ENABLED=false` in the deployment forces the desk off; else the
  admin's switch decides once saved; never saved, `NEWS_DESK_ENABLED=true` keeps the desk on as before. So this
  release changes nothing until someone saves the settings. The old "Paused" box is gone from the form (a saved
  pause is still honoured, and a save clears it).
- The banner on every Newsroom page, the health check and the "start a flow" guard use the same state and say who
  decided it.
- **Manual step, not done:** remove `NEWS_DESK_ENABLED` from the ConfigMaps (a jithendar.com change the owner
  applies). Until then nothing breaks: `true` keeps working as today.
- **News LLM caps removed** (second part): the seo-agent no longer enforces the global or per-job news LLM caps; the
  one LLM budget does. The fields are gone from Newsroom → Settings and the job editor's Budget tab (the keys stay
  in the schemas so saved rows still load). Image caps are unchanged. `docs/news/COSTS.md` is **not** updated yet.
- **Not done yet in P5:** default sources seeded disabled, topics review, the sectioned
  Newsroom settings, docs under `docs/news/`.
- Tests: `tests/news-desk-switch.test.ts` (new, 4). **Nothing was run** in the session.
