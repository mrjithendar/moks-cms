## Scheduling waits when capacity is short (D-387, KAN-166, 2026-12-16)

- Schedule topics now takes at most the owner's cap lowered by free capacity: open drafts and drafting runs (new
  optional limits in Topic ranking), free publication slots in the next 14 days and the LiteLLM budget above a reserve
  (10 % by default, read from the spend check, never changed).
- The limit is checked again under the schedule lock for every topic, so two runs at once cannot pass it.
- The run summary records the inputs, the effective cap and the reason; the Calendar's week planner shows the reason.
- No migration. Rollback: revert the pull request.
