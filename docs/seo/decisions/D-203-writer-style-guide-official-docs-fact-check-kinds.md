## D-203 The writer gets the style guide and the official docs sites; fact-check flags say why (2026-12-13, KAN-48)

- **Problem.** The Terraform draft "Terraform Infrastructure as Code: State, Modules and Plans in Practice" (draft run
  12487928, research brief daf3ba17) came back with 7 "External link … is not among the cited sources" flags and 16
  fact-check flags. Four causes in the drafting path:
  - `draft_topic_flow` dropped `styleGuide` from the calendar brief and `writer_input()` never set
    `WriterInput.style_guide`, so the writer's `style_guide` tool returned an empty text on every draft.
  - Every `needs_fact_check` item got the same reason, "The writer could not support this from the research brief",
    even "the style guide tool returned empty" or "no keyword data was given".
  - The web app cut each claim at 160 characters, mid-word ("one-t", "canno"), although the agent keeps 300.
  - The writer did not know which documentation sites count as official, so it reported developer.hashicorp.com as
    "not confirmed by the official_site tool" and linked pages it was never given.
- **Decision.**
  - **Style guide.** The flow keeps the brief's style guide in its state (`DraftTopicState.style_guide`) and passes it
    to the writer, whose `style_guide` tool serves it. An agent with that tool no longer gets the guide in its input
    block as well (`_input_payload`), so it is not sent twice (also the Editorial Quality Reviewer).
  - **Official docs.** `WriterInput.official_docs` lists the docs allowlist (`settings.docs_allowlist`). The writer
    may link to a page there only when it is among the brief's sources; one it knows but was not given is an
    unsupported item, never a link.
  - **Fact-check kinds.** `needs_fact_check` items are `{claim, kind}`: `unsupported`, `not_run`, `author_confirm`,
    `editor_note` (an unknown kind is `unsupported`; a plain string, the old format, is an unsupported claim). Each
    kind has its own reason (`FACT_CHECK_REASONS` in `app/flows/draft_topic.py`); the flag keeps `kind`. All stay
    warnings. The writer's prompt is `agents-v5`.
  - **Whole claims.** `validateNewArticle` keeps a claim up to 300 characters (`FACT_CHECK_CLAIM_MAX`, the agent's
    limit) and cuts a longer one at a word with "…" (`clipAtWord`).
- **Not in this change.** The gap research pass (the researcher verifies the writer's unsupported claims before the
  draft is saved, KAN-53) and the research source minimum, which stays the owner's setting (KAN-54).
