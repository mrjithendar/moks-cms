## Extra documentation sites, and a warning for every refused one (2026-12-04, D-145)

- **What changed.** The documentation allowlist setting now adds hosts to the built-in list ("Extra documentation sites
  agents may read"), and the web app's fetcher allows the hosts saved there (`src/lib/seo-agent/docs-hosts.ts`, asks
  the agent at most every 30 s). Before, a saved host replaced the list and the web refused it anyway (settings review
  F2). new_article_flow adds one warning per refused documentation site to the draft and logs it, even when other pages
  were fetched (run #17 wrote a vLLM article with no vLLM source and no warning). A temporary fetch failure (timeout,
  429, 5xx) is tried again instead of being kept for the run.
- **Files.** Agent: `seo-agent/app/config.py` (`docs_extra_hosts`, `docs_allowlist` property),
  `admin_settings/groups/agent_limits.py`, `tools/__init__.py`, `flows/new_article.py`; tests `test_admin_settings.py`,
  `test_drafting_and_lab.py`, `test_flows.py`. Web: `src/lib/seo-agent/{config,callbacks,docs-hosts}.ts`,
  `src/lib/news/callbacks.ts`, `src/lib/user-guide.ts`, `tests/docs-hosts.test.ts`. Docs: CREWS, SETTINGS, settings/
  {seo-agent,environment,admin-ui}, D-145.
- **Commands (local, on master 1366961 with #287).** seo-agent: full suite 846 passed, 21 skipped, 7 failed (the LightGBM
  tests: `libomp` is missing on this Mac, a known local-only failure); `ruff check app tests`: pass. Web (Node 26):
  `vitest run tests/docs-hosts.test.ts tests/agent-settings.test.ts tests/user-guide.test.ts tests/news-desk.test.ts
  tests/seo-v4-agent.test.ts`: 74 passed; `tsc --noEmit`: pass; eslint on the changed files: pass. Full vitest suite and
  `next build`: not run locally (CI runs them).
- **Open issues / next.** Add docs.vllm.ai (or any site) under Settings → Agent limits once this is released, then
  regenerate the vLLM draft. The two built-in lists are still copies kept equal by a test.
- **Manual steps.** None.
