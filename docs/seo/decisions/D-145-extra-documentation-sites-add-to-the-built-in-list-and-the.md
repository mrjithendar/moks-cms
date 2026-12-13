## D-145 Extra documentation sites add to the built-in list, and the web app's fetcher allows them too (2026-12-04)

- **What happened.** new_article_flow #17 ("Serving models with vLLM", 2026-12-03) wrote its article without one vLLM
  source: docs.vllm.ai is not on the documentation allowlist. Nothing warned, because the warning came only when no page
  at all was fetched, and three Kubernetes pages were. The fix through Settings did not work either (settings review F2):
  Agent limits → "Documentation sites agents may read" **replaced** the 45 built-in hosts, and the web app's fetcher,
  which every fetch goes through, never read it. A saved host passed the agent's check and was refused by the web.
- **Decision.** `SEO_AGENT_DOCS_ALLOWLIST` (env, and the Settings field, now "Extra documentation sites agents may
  read") **adds** hosts. In the agent it is `docs_extra_hosts`; `docs_allowlist` becomes a property (built-in + extra),
  so a live change applies at once. The web app's fetcher (`src/lib/seo-agent/docs-hosts.ts`) allows the built-in list,
  its own env value and the hosts saved in the agent, asked through `GET /admin-settings` at most every 30 seconds.
  When the agent cannot be asked, the last answer is kept (D6: kept by the agent, read by the web). The news fetcher
  uses the same list.
- **What the reviewer sees.** Every site the crew was refused becomes a warning on the draft ("Documentation not read:
  docs.vllm.ai … add it under Settings → Agent limits → Extra documentation sites agents may read, then regenerate"),
  at most five plus one summary flag, and a run-log warning, even when other pages were fetched. Only allowlist
  refusals count, including a redirect the web refuses; an `http://` URL is the agent's own mistake and is not listed.
- **Also.** A timeout, 429 or 5xx is no longer kept for the run. Run #17's agent retried a timed-out Kubernetes page and
  got the cached failure back, which it read as a refusal.
- **Not done.** A check before the crew starts: no calendar item has `sources` (0 of 17), so there is nothing to check
  the hosts of. A deployment can no longer shrink the built-in list (nobody set the variable: not on the web pod, not
  on the agent, no saved value).
