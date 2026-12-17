# KAN-188 production readiness

Last updated: 2026-12-17 19:15 UTC (final brief, workstream 7, items 45-48; owner decision D-444).

This page holds the final verdict for epic KAN-188 and the rules for giving it. The evidence behind every line is in
[kan-188-acceptance-matrix.md](kan-188-acceptance-matrix.md). The Lab detail is in
[lab-production-readiness.md](lab-production-readiness.md). The earlier review of the 15 editorial phases is
[production-readiness-report.md](production-readiness-report.md); it is kept as a record of 2026-12-16 and is not
updated.

## Verdict

**Not given yet.** It is given once, after the real 72-hour observation (brief item 45). That observation has not
started. Since D-444 (2026-12-18) the Ubuntu desktop on worker-4 is the only Lab and no Lab pod runs in the cluster,
so the Lab part is judged on the desktop.

Position today: **NO-GO** for the Lab and cloud parts. The editorial platform runs in production, but its newer
phases are not verified end to end.

## How the verdict is decided

- **GO:** every in-scope ticket of the locked 45-phase plan is production verified with evidence (not only merged),
  the 72-hour observation ran on real traffic with no open P0 or P1 defect, a backup was restored in isolation, and the
  rollback for each live change is written down.
- **CONDITIONAL GO:** the above holds except for items that wait on a named owner decision or an external account
  (for example AWS or moks-lab access). Each such item is listed with its owner, and nothing in it is live in
  production.
- **NO-GO:** any open P0 or P1, any in-scope item merged but not running, or no 72-hour observation.

A ticket is marked Done in Jira only with production evidence. Merged code alone never moves a ticket to Done.

## Where things stand

| Area | Brief items | State | What it waits on |
|---|---|---|---|
| Audit and acceptance matrix | 1 (WS1) | Done: matrix kept current (#764-#771, D-444) | Nothing |
| Worker-4 and infrastructure | 1-10 (WS2) | worker-4 joined, Ready, `moks.io/gui=true`, no taint; desktop applied; Lab pods retired (D-444, jithendar.com #124, k8s-deployments #204) | Owner deletes the retired Lab objects; desktop checks; D4; restore rehearsal |
| GUI Lab | 11-19 (WS3) | The desktop is the Lab (D-444); Lab dispatch paused, article Lab check off | Desktop checks, D4, the first experiment on the desktop |
| Cloud and observability | WS4, WS6 | Code merged; alert rules, SLO targets and AWS not applied | Owner approval of alert rules and SLOs; a real AWS sandbox account |
| Editorial and RAG | WS5 | In production; Phase 07 evaluation due 2026-12-20 (KAN-149) | The evaluation and the 20-draft review |
| Observation and verdict | 45-48 (WS7) | Defects logged (D1-D5); 72h not started | All of the above |

## Defects (brief item 46)

| Id | Severity | Summary | State |
|---|---|---|---|
| D1 | P2 | practice-dispatcher crashed on Valkey read timeouts | Fixed (practice-programming #12), 0 restarts since 16:25 UTC |
| D2 | P2 | Lab Jobs run in `jithendar` without the moks-lab priority class and role label | No longer applies (D-444: no Lab Jobs) |
| D3 | P3 | Lab wait queue is in memory | No longer applies (D-444: dispatch paused) |
| D4 | P2 (raised by D-444) | Desktop egress does not exclude worker-4's public address; the desktop now does the Lab work | Open; fix is a desktop PR for the owner's review |
| D5 | P3 | One seo-flow-dispatcher tick got a reply that was not JSON | Now logged (#770); seo-agent follow-up is with the owner |

No P0 or P1 is open.

## Owner steps that the verdict needs

1. Delete the retired Lab objects with the commands in jithendar.com `kubernetes/README.md`, "The Lab pods (retired)", once #124 has rolled seo-agent. Check the desktop (login, reconnect, restart, password rotation).
2. Approve the isolated restore rehearsal on a real backup (KAN-185).
3. Approve the alert rules and SLO targets (k8s-deployments #163) so the observation has alerts.
4. Approve the workload and spend limits for the 72-hour observation.
5. For the cloud part only: a real AWS sandbox account and k8s-deployments #161. Without it the cloud items stay out
   of production, which allows at most a CONDITIONAL GO.

## Out of scope

No new phases and nothing after Phase 45. EKS migration. KAN-225 to KAN-234. KAN-235 to KAN-238 are tracked in their
own task.
