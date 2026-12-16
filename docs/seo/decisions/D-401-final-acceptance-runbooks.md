## D-401 Final acceptance steps are prepared as runbooks and run only by the owner (KAN-178, KAN-181, 2026-12-16)

- **Why.** Section 6 of the second independent review of 2026-12-16 asks for everything needed to run the epic's final
  acceptance: isolated restore of the real backup, a controlled Topic Finder restart, a human evaluation of 20
  technical drafts, signed Lab evidence validation, emergency control testing, workflow interruption and recovery
  testing, and a 72-hour controlled observation. Each one changes production, spends budget or needs a credential
  only the owner holds, so none of them can be run by an agent. KAN-178's own deliverable is the 72-hour plan.
- **What changed.**
  1. `docs/engineering/final-acceptance-runbook.md` (new): the seven steps in order, each with its runbook (reusing
     `docs/BACKUPS.md` "Recovery rehearsal" and the tracker's production checks for KAN-162, KAN-169, KAN-160,
     KAN-166, KAN-177 and KAN-182), what it needs from the owner, what counts as a pass, when to abort and how to roll
     back, and where the evidence goes.
  2. `docs/engineering/72h-validation-plan.md` (new, KAN-178): scope, owner decisions to fill in (start, topics,
     spend cap), preconditions, success criteria, abort conditions (budget exhausted mid-window, agent outage),
     rollback (Emergency control Drain or Stop) and an evidence checklist of MCP read tools at fixed times.
  3. Two Jira subtasks of KAN-181 where no ticket existed: KAN-186 (controlled Topic Finder restart) and KAN-187
     (human evaluation of 20 drafts). The other steps are recorded on their existing tickets.
  4. `tests/final-acceptance-runbook.test.ts` (new): every step keeps its runbook, owner needs, pass and record parts;
     the plan keeps its required sections and says it is not started.
  5. The readiness report's owner actions O1, O4, O7, O10 and O11 point to the runbook.
- **Not done here.** Nothing was run. The topic finder stays off; automatic publishing stays off; no schedule, budget,
  Kubernetes object or production record was changed. The 72-hour window needs the owner's explicit OK.
- **Rollback.** Revert the pull request; nothing depends on the two documents at run time.
