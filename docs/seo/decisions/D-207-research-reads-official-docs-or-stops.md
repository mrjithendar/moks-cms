## D-207 Research reads the official docs or stops; the writer flags each claim it drops (2026-12-13, KAN-57/58/59)

- **Problem.** The Terraform re-run (research ad3dce77, draft 78a8e8ba) was the first after D-203 and D-205. The
  researcher's only fetch of developer.hashicorp.com/terraform/language/state timed out (the web fetch's 5 s limit).
  The tool said a retry may work; the researcher moved on. The brief was stored as complete with four site articles
  as its only sources. The writer, revising the earlier draft, then removed every claim that needed the HashiCorp
  docs (S3 locking, workspaces, modules, plan flags) and said so in one editor note. The gap check looks only at
  unsupported items, so it checked one claim. One flag also ended mid-word ("sensitive v"): the agent cut each claim at
  300 characters, which left the web app's cut at a word nothing to do.
- **Decision.**
  - `fetch_allowlisted_docs` tries a page once more itself after a timeout, 429 or 5xx before the agent hears of it,
    and records a page that still fails (`ToolContext.failed_docs`). The agent's execution metadata carries
    `docs_read` (pages read) and `docs_failed`.
  - content_research_agent_flow stores a brief as **insufficient** when the researcher tried official documentation
    and could read none of it (`docs_unread`): "Research insufficient: no official documentation could be read: … failed
    (timeout or server error) even after a retry. Regenerate the draft to research it again." One page read is enough;
    a researcher that never tried the docs is not held back.
  - The writer (prompt `agents-v6`) lists each claim it leaves out or removes for want of a fact as an `unsupported`
    item of its own, never folded into an editor note, so the gap check (D-205) can source it.
  - The agent keeps up to 1,000 characters of a fact-check claim (`FACT_CHECK_CLAIM_SENT`); the review shows 300, cut
    at a word with "…" (`clipAtWord`, `FACT_CHECK_CLAIM_MAX`).
- **Cost.** A second request for a page that failed; none otherwise.
