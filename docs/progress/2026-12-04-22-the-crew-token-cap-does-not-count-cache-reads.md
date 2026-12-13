## The crew token cap does not count cache reads (D-160, 2026-12-04)

- **Why.** The Editorial Calendar item "Next.js vs Traefik: Different Layers, and How They Fit Together" showed "The
  draft has 1 fact-check error(s). · description: Too small: expected string to have >=50 characters". Run #22 had
  stopped at "crew token cap 300000 reached" in the writer step, so the reviewer and the SEO editor never ran and the
  meta description stayed empty. The researcher's 11 calls used 227k tokens, 188k of them cache reads of its own
  transcript, which the cap counted like fresh input. Runs #18–#23 all hit the cap.
- **What changed.** The cap counts input, cache writes and output (`Usage.capped_tokens`), not cache reads. Reported
  tokens (run history, metrics, usage rows) are unchanged. The Settings help for "Tokens per crew run" says so.
- **Files.** `seo-agent/app/llm.py`, `seo-agent/app/crews/common.py`, `seo-agent/app/config.py`,
  `seo-agent/app/admin_settings/groups/agent_limits.py`, `seo-agent/tests/test_crews.py`, `docs/seo/COSTS.md`,
  `docs/settings/seo-agent.md`, `docs/seo/DECISIONS.md`.
- **Commands run.** `ruff check app tests`, `mypy app`: clean. `pytest` (full seo-agent suite): 903 passed, 22
  skipped, 7 failed; the 7 are the LightGBM tests that cannot load `libomp` on the Mac (master too). The two new
  tests fail with the old check.
- **Manual steps.** After merge and release: deploy jithendar.com with `restart: crews` (run pods use the agent's
  build). Then Generate again on the two calendar items that failed validation: "Next.js vs Traefik" (0429eb03) and
  "Terraform & IaC" (2b603ff7).
