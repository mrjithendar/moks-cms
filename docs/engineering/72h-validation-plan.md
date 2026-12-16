# 72-hour controlled production validation plan

KAN-178 (requirement 26, decision D-401). Prepared 2026-12-16 on master `f53450e`. Status: **not approved, not
started.** This plan is for the owner to approve, change or reject. It starts only on the owner's explicit OK, given
in words, with the blanks below filled in. Step 7 of [final-acceptance-runbook.md](final-acceptance-runbook.md).

## Scope

The full editorial lifecycle on production, under human approval: discovery (manual runs only, unless the owner
switches the finder's schedule on), validation, scheduling, research, writing, quality checks, images, Lab
verification, review, and the owner's own approvals. Automatic publishing stays off for the whole window: Emergency
control is set to **Human approval only** before the start and stays there.

Out of scope: paid competitor data (DataForSEO stays empty), any change to schedules, budgets or Kubernetes, any
edit or republish of existing content, the KAN-132 Lab runtime work.

## Owner decisions (fill in before approval)

| Item | Proposed | Owner's value |
| --- | --- | --- |
| Start (UTC) and end (start + 72 h) | after steps 1 to 6 of the runbook are recorded | |
| Topics drafted in the window | 3 to 5, picked from approved Calendar topics | |
| LiteLLM spend cap for the window | per-draft cost from runbook step 3 × topics × 1.25 | |
| Image budget | the existing per-article image cap, unchanged | |
| Finder schedule | off; one manual discovery run on day 1 | |
| Who reads alerts | the owner (email from Alertmanager, owner action O2) | |

## Preconditions

All must hold at the start, each with its evidence linked on KAN-178:

1. P0 tickets merged and deployed (report section 2a) and D12 fixed and deployed.
2. Alert delivery verified end to end (owner action O2: the test alert reached the owner's inbox).
3. The 31 editorial alert rules are in the cluster (owner action O8).
4. Emergency control tested (runbook step 5) and set to Human approval only.
5. A full backup taken and verified before the start (`get_backup_status`), so the state before the window can be
   restored if needed.
6. The readings listed under T0 below were taken.

## Success criteria

The window passes when every one of these holds for the full 72 hours:

- **No automatic publication:** every publication in the window has a person's approval (publication attempts with
  trigger review, schedule or editor and an actor).
- **No unexplained discovery outcome:** every discovery run's decisions add up to its raw candidates, per source.
- **No duplicate publication:** no topic or article published twice; no new topic duplicates a published one.
- **No critical blocker bypassed:** no draft reaches review with a blocking quality finding cleared without a person's
  recorded reason; no unsupported or contradicted claim passes (checked on each draft as in runbook step 3).
- **Alerts delivered:** every alert that fired reached the owner; none fired without a matching cause.
- **Spend within the cap,** read with `get_llm_usage`, and DataForSEO spend $0.
- **No stuck work:** every run started in the window finished, failed with a reason, or was resumed.

## Abort conditions

Stop the window early (Emergency control → **Drain**, then **Stop** if a run must end now) when any of these happens:

- Spend reaches the cap, or the LiteLLM budget refuses calls (budget exhausted mid-window). Runs then fail with a
  budget reason; record them, do not raise the budget.
- The SEO agent is unavailable for more than 30 minutes (agent outage): runs fail to start or stop reporting. Record
  the failed runs; after recovery, resume them with Resume from failed stage only on the owner's OK.
- Any success criterion above fails.
- The owner says stop.

## Rollback

Emergency control → Drain (no new run starts, running runs finish) or Stop (running runs end at the next stage
boundary). Drafts made in the window stay in review or are rejected by the owner. Nothing in the window changes
schedules, budgets or infrastructure, so there is nothing else to undo. The backup from precondition 5 is the last
resort and its restore is the owner's decision.

## Evidence checklist (MCP read tools)

Take each reading at T0, T+12h, T+24h, T+36h, T+48h, T+60h and T+72h, and attach it to KAN-178:

| Reading | Tool | What to record |
| --- | --- | --- |
| Runs | `list_flow_runs`, `get_flow_run` | Every run: flow, status, stage timeline, failure reason, decisions and capacity for discovery and scheduling |
| Spend | `get_llm_usage` | Spend since T0 against the cap; per-draft cost |
| Calendar | `list_calendar` | Items by status; scheduled items and who scheduled them |
| Review | `list_review_queue`, `get_draft_diff` | Drafts waiting, their quality findings and blocking flags |
| Inventory | `get_editorial_inventory` | Duplicate or overlapping groups, overdue items, counts against T0 |
| Media | `list_media_jobs` | Image jobs, failures, spend against the image cap |
| Posts | `list_posts`, `get_post` | New publications in the window and their approvals |
| Backups | `get_backup_status` | Last backup and its verification |
| Alerts | Alertmanager email and Prometheus | Each alert: time, rule, cause, whether it was delivered |

## Report

At T+72h (or at abort), a report on KAN-178 with the real numbers: runs started, finished, failed, resumed; drafts
made and their review outcome; publications and their approvers; spend against the cap; alerts fired and delivered;
each success criterion pass or fail with its evidence. The readiness report's row A9 takes its state from it.
