## D-387 Capacity-aware scheduling: the run's cap is the owner's cap lowered by free capacity (KAN-166, 2026-12-16)

- **Why.** Requirement 12 of the enterprise hardening epic (KAN-158). Schedule topics took up to the owner's cap
  (five, or every valid topic) whatever was already in flight: drafts waiting for review, drafting runs queued, free
  publication slots and the LiteLLM budget were not looked at. The web side's per-run cap (Phase 06, G-CFG-1) was also
  read before the schedule lock, so two commits of one run at the same moment could each see room and pass it.
- **Decision.** One pure function, `capacity()` in `src/lib/editorial/capacity-policy.ts`, decides the run's cap from
  recorded inputs; `src/lib/editorial/capacity.ts` reads them (one query) and never writes:
  - **Owner**: the per-run cap minus what this run already scheduled. "All valid topics" has none. It is never raised:
    capacity only lowers it (the live setting of 1 stays 1).
  - **Open drafts** (optional limit, Topic ranking → At most open drafts): items waiting to be written (dated, no post
    yet, writing due: every one without a preparation lead, else up to the lead), being researched or written
    (`article_research`), drafted with images or checks under way (`article_drafted`, `images_generated`) and waiting
    for review (`ready_for_review`, `content_validated`, `validation_failed`).
  - **Drafting runs** (optional limit, At most drafting runs at once): research, draft and image flow runs queued,
    running or retrying.
  - **Free publication slots** in the next 14 days under the publishing settings (no limit set: not a signal). Read for
    the candidates and the Calendar; a commit's own slot search already refuses a topic with no slot.
  - **LiteLLM budget** (Budget reserve, default 10 %): the tightest budget with a maximum from the last D-345 spend
    check (the `llm_spend_alert` setting row, refreshed every 15 minutes, older than two hours not used). At or below
    the reserve: 0. Above it: what the rest pays for at the average AI cost of one article over the last 30 days
    (D-394's run cost, at least three articles), minus topics already scheduled and not written yet. Without an
    estimate the budget only stops scheduling at the reserve. Read only: no budget is changed and LiteLLM is not
    called under the lock.
  - cap = the smallest room; the owner's cap wins a tie. The reason names the signal that set it, in a sentence, and
    every input is kept with it.
- **Where it holds.** The candidates callback returns `capacity` (cap, what set it, the sentence, every input); the agent
  selects at most that many (`topic_ranking.select`/`waiting`, a topic left out says why) and records it in the run
  summary (`result.capacity`: effective cap, limited by, reason, inputs). The commit reads capacity before claiming,
  and again for each topic inside `pg_advisory_xact_lock` (the schedule lock) before giving it a date, so two commits at
  once, of one run or of two, cannot pass the cap; a topic over it is released with the sentence. An older agent that
  sends more is still held to it. The Calendar's week planner shows the sentence under the publishing limits.
- **Defaults.** No open-drafts or drafting-runs limit and a 10 % reserve, so production schedules as before until the
  owner sets a limit (production had 31 drafts in review on 2026-12-16; a default limit would have stopped scheduling).
  With the team budget at $85.16 of $100 that day, the budget signal leaves about $4.84 above the reserve.
- **No migration.** The limits are part of the Topic ranking setting (an optional `capacity` object); a save without it
  keeps the stored one. Rollback: revert the pull request.
- **Limits.** The budget is the last reading, up to 15 minutes old. Slot counting looks 14 days ahead (at most 100
  slots). A run's cost estimate is an average, not a forecast of one article.
