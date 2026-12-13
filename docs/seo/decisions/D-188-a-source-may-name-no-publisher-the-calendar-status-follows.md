## D-188 A source may name no publisher; the calendar status follows the pipeline state (2026-12-13)

- **Found live.** Five calendar items stopped at `validation_failed` with `sources.0.publisher: Too small: expected
  string to have >=1 characters` (also `sources.1.publisher`): a data-format refusal, not a fact error. The outline post
  copies the brief's sources with `publisher: ""` when a web source names none (`createDraftFromItem`), and the editor
  stores "" for a line `Title | URL |`, but the article schema (`lib/content/schema.ts`) required a non-empty publisher.
  Separately, the row's `status` disagreed with `pipeline_state`: "drafting" on `generation_failed` / `research_failed`,
  "in_review" on `validation_failed`, because only some writers set `status` and `moveTo()` never did.
- **Decision 1.** A source's publisher is optional. The schema reads an empty or blank one as absent; the article page
  shows the title alone; `post.sources[].publisher` is typed optional; the editor accepts `Title | URL`. Title and URL are
  still required. Fact checks are unchanged: an error flag on the draft still fails validation
  (tests/editorial-research-drafting.test.ts). The agent's pydantic models already allowed `publisher = ""`.
- **Decision 2.** One table (`lib/editorial/calendar-status.ts` `STATUS_RULES`) says which statuses each pipeline state
  rules out and what the status becomes (EDITORIAL_AUTOMATION.md "The stored status follows the state"). `moveTo()`
  applies it to the item on every call that is not refused by `from`; `reconcileCalendar()` applies it before the
  calendar is shown, which catches writers that set `status` without moving the state. Only contradictions change;
  `published` and `dropped` are never touched; drafting / in_review are never set on an item without a post (the
  existing rule sends those back to approved). No pipeline transition changed.
- **Migration 0085** (`0085_calendar_status_sync.sql`) applies the same table once to the rows written before; a test
  seeds every state × status × post combination and checks the migration against the table. Rollback
  (`src/db/rollback/0085_calendar_status_sync.down.sql`) only removes the ledger row: the replaced statuses were
  contradictions the app would correct again, so they are not restored.
- **Not in this decision.** Items already in `validation_failed` because of the publisher are checked again only after
  their post is saved (unchanged rule) or a person retries them.
