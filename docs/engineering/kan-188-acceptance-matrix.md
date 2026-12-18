# KAN-188 (MOKS-CMS) acceptance matrix

**Updated:** 2026-12-17, about 19:15 UTC (2026-12-18 IST): owner decision D-444 (final implementation brief, workstream 1).
**Owner of this file:** the KAN-188 final acceptance task. Workstreams 4-6 add their results here as they land.

**Final verdict:** not given yet. It comes after the 72-hour observation (item 45), which has not started because the
critical Lab blockers below are still open. Current position: **NO-GO** for the Lab and cloud parts, editorial parts
in production but not verified end to end.

## Owner decision D-444 (2026-12-18 IST): the desktop is the only Lab

The owner made the Ubuntu desktop on worker-4 the only Lab ("I wanted to make gui is the only lab no other pods should
needed", then "Make the change"). jithendar.com #124 pauses Lab dispatch, turns the article Lab check and crew
research runs off, and removes the tool cache, emulator pool, vCluster slots and the never-applied moks-lab group from
Git; k8s-deployments #204 stops applying the slots. The live objects go when the owner runs the delete commands in
jithendar.com `kubernetes/README.md`. Effect on this matrix:

- Items 5-9 and 11-19 are judged on the desktop. Lab Jobs, the moks-lab admission rules (#122) and the moks-lab move
  (KAN-193) are no longer needed.
- D2 and D3 no longer apply. D4 is raised to P2.
- Evidence, media and draft badges (KAN-195, 196, 215, 217) have no producer in the cluster. A path from the desktop
  into the CMS is a follow-up the owner can ask for; it is not in the locked plan.

## What changed since the audit

| Item | Change | State |
|---|---|---|
| Lab node contract (brief item 6) | Decided by the owner's final brief: worker-4 is an ordinary worker, Lab runs only there, picked by name and the `moks.io/gui` label, no Lab taint. Recorded as D-440 | Code ready |
| Lab placement (item 5) | moks-cms #765: seo-agent, the Lab target, the admin pages and migration 0141 select `kubernetes.io/hostname=worker-4` and `moks.io/gui=true`, check the node's name, refuse tainted nodes, never fall back | Merged 14:35 UTC (99dd470) on the owner's yes; release run 50077362937 published and rolled out 14:47 UTC; seo-agent pod running on worker-4. No Lab Job has run yet |
| Lab admission (item 5, 7) | jithendar.com #122: `moks-lab-pods` requires the same selector and refuses Lab or wildcard tolerations; `moks-lab-placement` removed; verify script checks worker-4 | Merged 14:36 UTC (dea3d13), never applied; retired by D-444 (jithendar.com #124) |
| binfmt and istio-cni exclusions | k8s-deployments still excludes nodes labelled `moks.io/workload=lab`. No node has that label now, so both run on worker-4 like on every worker. istio-cni is needed there for meshed normal workloads (brief item 6) | Not changed; not checked on the cluster (istio-system and binfmt are not readable here) |
| moks-lab repository | Not reachable from this project (no access), so items 16 and the moks-lab half of item 8 cannot be checked | Owner action |

## Worker-4 and infrastructure (brief items 1-10)

| Item | Evidence (2026-12-17) | State |
|---|---|---|
| 1. Desktop image (#189 and later) | k8s-deployments #189-#198 merged; "Build Ubuntu desktop image" green on #194 and #197 | Merged; owned by the desktop task |
| 2. RDP password | "Ubuntu Desktop - Management" copies the Contabo secret into Secret `ubuntu-desktop-password` (run 50062185489 ✓). The set-password step is the owner's | Implemented; not checked by a login here |
| 3. XFCE desktop on worker-4 | Helm release in `minikube-infrastructure`, applied by "Create Contabo k3s". Run 50074756293 (14:22 UTC) failed before any change on the ADMIN_CIDRS check; the infrastructure-only run 50076790660 (14:32-14:38 UTC, at 8062813, which includes #191 and #196) passed and updated `ubuntu_desktop`, `prometheus` and `istio_edge` (0 added, 3 changed, 0 destroyed). k8s-deployments #201 (ed89f6f) also accepts a bare address in ADMIN_CIDRS from now on | Applied; desktop login not checked here |
| 4. Desktop checks (login, reconnect, restart, password rotation, shutdown) | Namespace `ubuntu-desktop` is not readable through the read-only cluster connector | Not verified |
| 5-6. Lab scheduling | moks-cms #765 (D-440); `nodes.auto.tfvars` gives worker-4 only `moks.io/gui=true`. D-444: the Lab is the desktop on worker-4, and seo-agent creates no Lab Job | Desktop on worker-4; placement code live but unused |
| 7. Lab isolation | D-444: no Lab pods, so the moks-lab group is retired (never applied). The desktop's own isolation: egress internet minus private ranges, no Kubernetes token; D4 open | D4 open (P2) |
| 8. Kubernetes access | D-444: the desktop has no Kubernetes token; moks-lab repository write access still not checkable (repository not reachable) | Desktop: no cluster access by design |
| 9. Python vs Go on worker-4 | D-444: runs on the desktop (Python 3 and Go installed there) | Not run |
| 10. Backup and recovery | See below | Partly verified |

**Backups (item 10), read from the site's backup API.**
- Schedule: the "website-full-backup" flow runs daily at 02:00 IST.
- Archives: encrypted; stored in R2 bucket `jithendar`; retention keeps 30 per type.
- Newest archive: `jithendar-com-backup-2026-12-16-203105-full.zip`, 305 MB.
  - SHA-256 `dbebfdd2…`.
  - Database: 175 tables, 131,116 rows, 10 secrets redacted, 20 tables excluded by policy (sessions, tokens, job queue, locks, caches, this deployment's own run history).
  - Uploads: 774 files, none referenced but missing.
  - Signature: valid. Verified again on 2026-12-17 at 03:31 UTC.
- What the archive holds:
  - Drafts, published posts, settings, crew and flow configuration, Lab targets and settings, and evidence rows all sit in included tables.
  - `database/schema.json` records the schema version and the migrations.
- Gaps:
  - The 2026-12-15 run failed after three attempts, because the worker restarted during deployments. So one day has no backup.
  - RPO is up to 24 hours.
  - No isolated restore rehearsal has run on a real archive (KAN-185). The tooling for one exists: `scripts/restore-rehearsal-report.ts` and the `restore-rehearsal` namespace. Running it needs the owner's yes and key access.
  - RTO is not measured.

## GUI Lab (brief items 11-19)

Checked in code at moks-cms c9138ac5, jithendar.com dea3d13 and k8s-deployments ed89f6f. No Lab Job has run, so
nothing in this section is verified in production. Since D-444 the Lab is the desktop: the "D-444" note on each row
says what that changes.

| Item | Evidence (2026-12-17) | State |
|---|---|---|
| 11. Claude Code in the GUI Lab | Research mode sets `ANTHROPIC_BASE_URL` to LiteLLM and reads the key from Secret `seo-lab-research` (`lab.py`). The recipe path (`lab_recipe_runner.py`, `LAB_LLM_BASE_URL`/`LAB_LLM_KEY`) has no launcher and no key | Partially implemented; D-444: Claude Code is installed on the desktop and runs there with the owner's own login |
| 12. Pinned tools | Pinned: base image digests, Playwright, kubectl 1.32.3, helm 3.17.2, terraform/tofu, Claude Code 2.1.346 with SHA-256, awscli 1.46.3. Not pinned: apt `python3`, `nodejs`, `golang-go`, `git` (`Dockerfile.lab`); `freeze` and `agg` downloads have no checksum | Partially implemented; D-444: the desktop image's pins apply instead |
| 13. Browser and terminal automation without RDP | Terminal capture (asciinema, then agg/freeze) is wired. The GUI image is not pushed (`lab-gui-image.yml`) and no Job template uses it | Partially implemented; D-444: Firefox, asciinema and ffmpeg on the desktop; no cluster automation |
| 14. Evidence | Signing and storage code and tests exist. `SEO_LAB_EVIDENCE_KEY` is not set in the manifests; `send_media` has no caller outside tests | Partially implemented; D-444: no producer while the Lab is the desktop |
| 15. "MOKS-Labs" watermark | Default text is "MOKS-Labs" everywhere it renders; tested (#753, #755). The text is admin-editable (up to 40 characters), so the exact spelling is a setting, not enforced | Implemented and tested |
| 16. Commits to moks-lab | Publication code and tests exist (#752, #756). No `LAB_PUBLISH_GITHUB_TOKEN`; the moks-lab repository is not reachable from this project | Implemented, not configured; D-444: from the desktop, with the owner's own Git access |
| 17. Evidence in drafts | Draft evidence panel and the "Verified by MOKS-Labs" badge are tested; the badge stays hidden until signed evidence exists, and none does | Implemented and tested; D-444: no signed evidence will exist until a desktop-to-CMS path is built |
| 18. Cleanup and recovery | Job TTL 60 s, leftover cleanup, 180 s queue timeout, no fallback node. The wait queue is held in memory, so a restart drops queued runs instead of re-queueing them. Lab alert rules are in the repository only | Implemented and tested; alert rules not applied; D-444: nothing to clean up in the cluster after the owner's delete step |
| 19. RDP and Lab isolation | moks-lab manifests are not applied, so Lab pods share namespace `jithendar` with NetworkPolicies `seo-lab-sandbox` and `seo-lab-research`. The desktop's egress policy allows 0.0.0.0/0 minus RFC 1918, which does not exclude worker-4's public address. Capacity with RDP active is not measured | Partially implemented; D-444: RDP and Lab are the same desktop; D4 (P2) open |

## Defects found (brief item 46)

| Id | Severity | Finding (read-only cluster check, 2026-12-17) | Owner | State |
|---|---|---|---|---|
| D1 | P2 | practice-dispatcher restarted on `redis.exceptions.TimeoutError: Timeout reading from valkey-master.redis.svc.cluster.local:6379` (from `queue.take` → BLMOVE): 14 restarts on the worker-4 pod and 7 on the worker-2 pod in about 2.5 hours, last at 15:17 UTC. Cause: redis-py 8.2.0 gives `Redis.from_url` clients a 5 s socket timeout and no retries, and the dispatcher's loops did not catch Redis errors, so one late Valkey reply ended the process. Valkey's own probes also time out now and then | practice-programming #12 | Fix merged (47c0783) and rolled out at 16:25 UTC: 15 s socket timeout, retries on broken connections, loops log `redis.unavailable` and back off. New pods at 0 restarts; confirm in the 72h observation |
| D2 | P2 | Lab Jobs are created in namespace `jithendar`, with no `priorityClassName` or `moks.io/lab-role`, so they do not meet the moks-lab admission rules (#122) once applied | KAN-193 | No longer applies: D-444, no Lab Jobs |
| D3 | P3 | The Lab wait queue is held in memory, so a seo-agent restart drops queued Lab runs instead of re-queueing them | KAN-193 | No longer applies: D-444, dispatch paused |
| D4 | P2 | The desktop's egress NetworkPolicy allows 0.0.0.0/0 minus RFC 1918, which does not exclude worker-4's own public address. Raised from P3 by D-444: the desktop now does the Lab work | KAN-191 | Open; the fix is a desktop PR for the owner's review |
| D5 | P3 | One seo-flow-dispatcher tick (Job 29958814, worker-4, 17:34 UTC Dec 17) failed with a bare `JSONDecodeError`: seo-agent's reply to `POST /schedules/dispatch` was not JSON, and the trigger did not log its status, so the cause is not visible. The next tick succeeded; it was the only failed tick in the hour of events kept (about 60 ticks) | This PR (seo-agent `app/trigger.py`) | The trigger now logs the status, content type, server and the first 200 characters of a non-JSON reply. Watch for repeats in the 72h observation |

## Sources and definitions

**Sources read**
- **Jira:** descriptions, comments and statuses of KAN-143..157, KAN-189..198 and KAN-205..224.
- **GitHub merged PRs:** moks-cms #570–#762; jithendar.com #115, #116, #119, #120; k8s-deployments #132–#193; moks-rag #49.
- **GitHub Actions runs:**
  - moks-cms `ci-moks-cms.yml`, jobs `publish` and `rollout`.
  - jithendar.com "deploy to kubernetes".
  - k8s-deployments cluster, infra and desktop workflows.
- **Code and tests in local clones:**
  - moks-cms at ad79b0b; jithendar.com at abeee7b; k8s-deployments at 9684ae2; moks-rag at fbdb177.
  - moks-cms docs: `docs/engineering/*readiness*`, `lab-transformation-progress.md`, `docs/progress/2026-12-17-*`.
- **Runtime facts** (read-only cluster check, 2026-12-17):
  - 5 nodes are Ready: master-1, worker-1..4.
  - worker-4 has only the custom label `moks.io/gui=true` and no taint.
  - Since #765 (14:47 UTC) Lab placement selects worker-4 by name and `moks.io/gui=true`. Admission on the cluster is still the old one (lab group not applied), so the `moks-lab-placement` policy, if present, still asks for the old labels and taint.

**Definitions**
- **Deployed:**
  - moks-cms: a successful `rollout` job in a CI release run that started after the PR merged. That run is either the PR's own run, or a later one that carried it ("covered by"). Releases are cancelled when a newer one supersedes them, and every later rollout ships master HEAD (D-362). The latest successful rollout is **50046367526**, for #762 at ad79b0b, so every moks-cms PR listed here is in production code.
  - jithendar.com: a successful "deploy to kubernetes" run.
  - k8s-deployments: a successful apply run.
- **Verified:** test files exist for the area, and CI was green at merge.
  - This review did not re-run any tests.
  - **Production verification** means someone saw it working in production: a browser check, a real run or a measured result. A successful rollout alone does not count. No browser has opened the live site or the admin pages, because a Cloudflare check blocks automated browsers. So no row has browser-level production verification.
- **moks-cms run ids:** "not matched" means no release run was found within 30 minutes of the merge. Code from those PRs still shipped with later rollouts.

**Counts**

| Classification | Rows |
|---|---|
| Already completed and verified | 2 |
| Implemented but unverified | 20 |
| Partially implemented | 7 |
| Missing implementation | 0 |
| Blocked by external dependency | 16 |
| **Total** | **45** |

## Matrix

| Jira | Phase | Requirement | Jira status | Implementation status | Repo | PRs / merge SHA | Deployment | Automated tests | Production verification | Remaining blockers | Owner action |
|---|---|---|---|---|---|---|---|---|---|---|---|
| KAN-143 | 01 | Editorial architecture audit | Done | Already completed and verified | moks-cms | #570 080497a, #581 3c69103 | Docs only; rollout skipped (49572439025, 49639790490) | n/a (docs) | n/a (audit document) | None | None |
| KAN-144 | 02 | Editorial workflow reliability | Done | Implemented but unverified | moks-cms | #574 043be1b, #578 a0d3d47, #585 4ffec5e, #588 03a0ff2, #589 3d04727, #593 0f2e345, #596 5b8f0a0, #612 001fae3, #577 320d92b | 49580757308 ✓, 49634604797 ✓, 49640966612 ✓, 49645583181 ✓; others not matched, shipped in later rollouts | flow-recovery, flow-checkpoints, editorial-workflow-e2e | None observed | Readiness report says "mostly met"; no live end-to-end run | Run one supervised end-to-end draft |
| KAN-145 | 03 | Unified Editorial Calendar | Done | Implemented but unverified | moks-cms | #580 7f48090 | 49638410344 ✓ | calendar-panels | None; readiness report: not browser verified | Browser check blocked by Cloudflare | Open the calendar in a browser |
| KAN-146 | 04 | Intelligent topic discovery | Done | Implemented but unverified | moks-cms | #575 b63ed8f, #579 67d47a0, #653 1708100, #657 b292873 | 49583509396 ✓, 49634379249 ✓, 49721770000 ✓, 49723952892 ✓ | editorial-discovery-funnel, test_find_content_topics | None; topic finder paused, not measured | Topic finder is off | Decide on the supervised finder restart (KAN-186) |
| KAN-147 | 05 | Topic validation and ranking | Done | Implemented but unverified | moks-cms | #582 26a0434, #603 71a5ecc | 49687795376 ✓; #603 run 49695681515 failed, covered by 49699393426 ✓ | test_topic_ranking, test_validate_calendar_topic | None | No live ranking run | Covered by finder restart |
| KAN-148 | 06 | Intelligent editorial scheduling | Done | Implemented but unverified | moks-cms | #594 0c15003, #610 0e37275 | #594 cancelled, covered by 49699393426 ✓; #610 not matched, shipped later | test_schedule_topic | None; no production scheduling run | Finder off | Covered by finder restart |
| KAN-149 | 07 | Evidence-driven content research | In Progress | Implemented but unverified | moks-cms, moks-rag | #583 159b8e3, #604 1c2bed6, #620 99d46bb, #628 5cfd18a; moks-rag #49 9e8749f | 49690411013 ✓; others not matched, shipped later | test_research_evidence, test_research_drafting | None; no production research run | Phase 07 evaluation result due 2026-12-20 noon IST | Run or approve the Phase 07 evaluation |
| KAN-150 | 08 | Engineering-grade content writing | Done | Implemented but unverified | moks-cms | #584 9eeb7f5, #587 a37723c (docs) | 49642142179 ✓ | test_writing, test_section_rewrite, article-quality | None | 20-draft human evaluation not done | Do the 20-draft human evaluation (KAN-187) |
| KAN-151 | 09 | Content-aware visual generation | Done | Implemented but unverified | moks-cms | #586 08cbbea, #632 344425d, #641 da3e45c | 49644106515 ✓; others not matched, shipped later | content-aware-visuals | None; readiness report: partly met | No live visual-quality review | Review generated visuals on 2–3 drafts |
| KAN-152 | 10 | Engineering Lab verification | Done | Implemented but unverified | moks-cms | #595 08dc803, #602 100129f, #607 25e71b3, #629 fbc9392, #638 00f1780 | 49693146835 ✓, 49699393426 ✓; #602 cancelled and covered; others shipped later | test_drafting_and_lab, lab-article-evidence | None; no Lab node, so no Lab run | No Lab run; D-444 turned the article Lab check off | D-444: no Lab pods; run the experiment on the desktop |
| KAN-153 | 11 | Content quality and factual accuracy | Done | Implemented but unverified | moks-cms | #598 8a95ac7 | 49695499592 ✓ | quality-claims, quality-regression, test_quality_flows | None | Readiness report said "partly"; quality-gate-off gap fixed later per enterprise-hardening-progress.md | None beyond the human evaluation |
| KAN-154 | 12 | Enterprise publishing governance | Done | Implemented but unverified | moks-cms | #605 b2e0969, #630 f288634, #648 98166cb, #654 b9d6c0e, #656 4da7a4f, #663 66bdf71 | 49704869304 ✓, 49722722181 ✓, 49729046931 ✓; #630/#648/#656 cancelled, covered by 49716262440/49721770000/49723952892 ✓ | publishing-governance, editorial-publication | None | 10 statuses exist in the API only, not in the UI | Accept the API-only statuses, or ask for UI |
| KAN-155 | 13 | Self-maintaining technical content | Done | Implemented but unverified | moks-cms | #613 2dac5b0, #762 ad79b0b | 49704770381 ✓, 50046367526 ✓ | editorial-maintenance, maintenance, test_reverify_flow | None | Rows 26/27 done per implementation-progress.md; no live maintenance run | None |
| KAN-156 | 14 | SEO intelligence and continuous improvement | Done | Partially implemented | moks-cms | #601 54c5a6e, #622 8a257c7, #647 3205fba, #614 680e8de, #618 bfd2109, #627 35a10e1, #631 7d26fe4 | 49695281895 ✓, 49706003712 ✓, 49716262440 ✓; others shipped later | seo-intel-*, seo-market-readers, seo-attention | None | Competitor gaps and competitor backlinks not built; no paid sources by owner default | Accept the gap or approve a paid data source |
| KAN-157 | 15 | Enterprise production readiness | In Progress | Blocked by external dependency | moks-cms, k8s-deployments, jithendar.com | #655 e9300ff, #659 27c11e2, #662 10a3710 (docs), #615 3232ebd, #621 817b115; k8s #132 b0471d2; jithendar.com #115 ae42a05, #116 0fc6df5 | 49727933695 ✓ (#655 covered); jithendar.com 49726405297 ✓, 49725141396 ✓ | backup-*, alertmanager-webhook | None; readiness verdict "not ready", browser tests could not run | Alertmanager token plus terraform apply; ruleset import; isolated restore not run | Create the Alertmanager token, import the ruleset, run the isolated restore (KAN-185) |
| KAN-189 | 16 | Existing Lab audit and consolidation plan | Done | Already completed and verified | moks-cms, k8s-deployments | #732 57b741a, #734 be12e43; k8s #153 6d6444b | 49824248167 ✓, 49861474894 ✓ | n/a (audit) | n/a | #153 checks removed by k8s #174 | None |
| KAN-190 | 17 | Join the GUI VPS as a K3s worker | In Review | Partially implemented | moks-cms, k8s-deployments | #733 2f1c835; k8s #154 b3994d2, #155 fc3a4a2, #156 6705e20, #157 28952f4, #158 2b68f78, #173 5733041, then #174 2c9bd24, #175 659652f | worker-4 create runs 50032502118, 50035989767, 50036630021 ✓ | test_contabo_desktop, test_binfmt | Node worker-4 Ready, label `moks.io/gui=true`, no taint (cluster check) | Ticket text still describes a dedicated, tainted node; the final brief replaces that (D-440) | Accept worker-4 as the Lab worker per the brief |
| KAN-191 | 18 | Isolate GUI worker, enforce K8s access controls | In Review | Blocked by external dependency | jithendar.com | #119 c64f387; #122 dea3d13 (D-440 admission) | `lab-*.yaml` are not in any CI group, so **not applied** | test_lab_isolation.py (183 passed with #122), lab-isolation-verify.sh | None | D-444: moks-lab group retired (never applied); D4 open on the desktop | Delete the retired Lab objects (jithendar.com #124 README); review the D4 desktop fix |
| KAN-192 | 19 | Manage Lab targets and capabilities in CMS | In Review | Blocked by external dependency | moks-cms | #735 9050715; #765 99dd470 (migration 0141) | 49884342713 ✓ | lab-targets, lab-status, test_lab_probes | None; no probe has run | D-444: target row kept; dispatch paused, so no probe runs | Acceptance text to update for the desktop Lab |
| KAN-193 | 20 | Route every Lab Job to worker-4 | In Review | Partially implemented | moks-cms, jithendar.com | #735 9050715; #765 99dd470, jithendar.com #122 dea3d13 (D-440) | 49884342713 ✓, 50077362937 ✓ | test_lab_placement (identity, spoof, taint and fallback cases) | None; no Lab Job has run | D-444: no Lab Jobs; the moks-lab move is dropped | Acceptance text to update for the desktop Lab |
| KAN-194 | 21 | Automate browsers, GNOME, Claude Code, dependencies | In Review | Partially implemented | moks-cms, k8s-deployments | #735 9050715, #755 2babc76; k8s #176 2a605a0 | 49884342713 ✓, 50001295159 ✓; Ubuntu Desktop Management 50062185489 ✓ | test_lab_recipes, lab-brand | None | GNOME helper, RDP responsiveness check and live Claude Code via LiteLLM not built; Chromium, AWS CLI and Helm pinning plus VS Code seccomp still open | D-444: Claude Code runs on the desktop with the owner's login; no Lab pod key needed |
| KAN-195 | 22 | Signed Lab evidence and media per revision | In Review | Blocked by external dependency | moks-cms | #735 9050715, #753 391832a | 49884342713 ✓, 49995363319 ✓ | lab-signed-evidence, test_lab_evidence, test_lab_media | None; no signed evidence exists | D-444: no producer in the cluster | A desktop-to-CMS path, if the owner asks for one |
| KAN-196 | 23 | Lab verification in CrewAI editorial flows | In Review | Blocked by external dependency | moks-cms | #735 9050715 | 49884342713 ✓ | test_drafting_and_lab, test_reverify_flow | None | D-444: no producer in the cluster | A desktop-to-CMS path, if the owner asks for one |
| KAN-197 | 24 | Unified Lab admin, monitoring, alerts | In Review | Partially implemented | moks-cms | #735 9050715, #754 c508f43, #760 eabb309 | 49884342713 ✓, 49996344067 ✓, 50031348520 ✓ | lab-settings, lab-status, kan188-admin-settings | None; Lab settings page not browser checked | No admin pause, resume or cancel for Lab verification runs found; desktop backups and alerts open | Open Lab settings in a browser |
| KAN-198 | 25 | Validate migration, retire components, acceptance | In Progress | Partially implemented | moks-cms | #735 9050715, #736 41dab5e (docs) | 49884342713 ✓ | n/a | None; readiness doc says NO-GO and is stale | 72h check not run; retired Lab objects still on the cluster | Delete the retired Lab objects (incl. `moks-lab`); approve the 72h run |
| KAN-205 | 26 | Trace articles across agents, version prompts/skills/models | In Review | Implemented but unverified | moks-cms | #739 eb17d5b | Cancelled 49970259461, covered by 49970304808 ✓ | lineage, editorial-lineage, test_lineage | None | LINEAGE_EXPORT_ENABLED is on but not checked live | Open the lineage view in a browser |
| KAN-206 | 27 | Recover interrupted workflows, replay stages | In Review | Implemented but unverified | moks-cms | #742 37bc3e7, #744 dc32569, #746 b7a5b87 | 49972037597 ✓, 49974288030 ✓, 49975452168 ✓ | flow-recovery, stage-replay-panel, test_flow_recovery(_live) | None | Prometheus rules not applied | None beyond the alert rules |
| KAN-207 | 28 | Agent SLOs, quality evaluations, alerts | In Review | Blocked by external dependency | moks-cms, k8s-deployments | #737 872daf5; k8s #163 bd2377e | Cancelled 49969628878, covered by 49970304808 ✓; k8s rules **not applied** | slo-rules, slo-evaluate, slo-alert-delivery; test_moks_cms_agent_slo_alerts.py | None | Alert rules and SLO targets need the owner's yes | Approve SLO targets and apply the rules (#163) |
| KAN-208 | 29 | Cloud sandbox accounts, workload identity | In Review | Blocked by external dependency | moks-cms, k8s-deployments | #738 8ba4beb; k8s #161 d49c988 | 49968035129 ✓; k8s #161 merged, **not applied** | lab-cloud-accounts; test_lab_sandbox_aws.py | None | No AWS sandbox account; LAB_CLOUD_CREDENTIALS off | Provide an AWS sandbox account; apply #161 |
| KAN-209 | 30 | Infra policy, plan approvals, limits | In Review | Blocked by external dependency | moks-cms | #740 c9c5f1d | 49969191541 ✓ | lab-cloud-plans | None | No AWS account; LAB_CLOUD_PROVISIONING off | Approve the first plan once the account exists |
| KAN-210 | 31 | Cloud spend control, audit, recovery of abandoned resources | In Review | Blocked by external dependency | moks-cms, k8s-deployments | #741 ea34aa1; k8s #161 d49c988 | 49970304808 ✓; #161 not applied | lab-cloud-spend; test_lab_sandbox_aws.py | None | No billing or inventory feed | Connect a billing feed and inventory adapter |
| KAN-211 | 32 | Design experiments, resume after prerequisites | In Review | Implemented but unverified | moks-cms | #743 f490063 | 49973894387 ✓ | lab-experiments-plan, lab-experiments-lifecycle, test_lab_plan | None | No experiment has run | None |
| KAN-212 | 33 | Generate reproducible Terraform, code, benchmarks | In Review | Implemented but unverified | moks-cms | #747 3f86cd6 | 49977212799 ✓ | lab-experiments-generate | None | No experiment has run | None |
| KAN-213 | 34 | Provision approved cloud experiments, verify destruction | In Review | Blocked by external dependency | moks-cms, k8s-deployments | #748 a8b3679; k8s #166 4abcc05 | 49979668423 ✓; #166 not applied | test_lab_sandbox_aws.py | None | AWS trial not approved; LAB_CLOUD_PROVISIONING off | Approve the AWS trial; apply #166 |
| KAN-214 | 35 | Benchmark Python vs Go on Lambda | In Review | Blocked by external dependency | moks-cms | #749 c98ee45 | 49981821406 ✓ | lab-benchmark-analysis | None | AWS trial not approved | Approve the Python-vs-Go trial |
| KAN-215 | 36 | Capture screenshots, charts, recordings, GIFs | In Review | Blocked by external dependency | moks-cms | #751 a8843c8, #752 fa87e87, #755 2babc76 | 49983806271 ✓, 49990461639 ✓, 50001295159 ✓ | lab-media, test_lab_media, test_lab_brand_motion | None; no branded asset in production | No Lab run, so no media | D-444: no Lab pods; run the experiment on the desktop |
| KAN-216 | 37 | Publish experiment code via moks-lab PRs | In Review | Blocked by external dependency | moks-cms | #752 fa87e87, #756 2000630 | 49990461639 ✓, 50002341130 ✓ | lab-publication | None | No Lab GitHub token; moks-lab repo not reachable | Provide a Lab GitHub token and moks-lab access |
| KAN-217 | 38 | Evidence-backed articles, full cloud workflow | In Review | Blocked by external dependency | moks-cms | #757 66973f9 | 50006537456 ✓ | lab-article-evidence, test_lab_flagship | None | Needs the owner-approved AWS trial plus a Lab node | Approve the AWS trial (after the Lab node) |
| KAN-218 | 39 | Learn from execution history, propose recipe improvements | In Review | Implemented; wiring fixed (D-446) | moks-cms | #745 9b28437; wiring: branch `claude/project-thread-1ck1y7` (D-446) | 49978210325 ✓ | lab-learning, lab-run-lifecycle, lab-experiments-lifecycle | None | Wired by D-446: the cloud experiment lifecycle calls `recordOutcome` (via `labRunFinished`) when a run ends and `findReusableEvidence` (via `reuseBeforeDispatch`) before apply; the evidence callback records an accepted recipe run. No live run until the Terraform runner is wired (D-418) and Lab dispatch resumes (D-444); the seo-agent has no recipe dispatcher yet | Review and merge the wiring PR |
| KAN-219 | 40 | Predict cloud and AI cost per verification | In Review | Implemented; wiring fixed (D-446) | moks-cms | #750 0e60198; wiring: branch `claude/project-thread-1ck1y7` (D-446) | 49985867045 ✓ | lab-cost-forecast, lab-run-lifecycle, lab-experiments-lifecycle | None | Wired by D-446: every finished cloud experiment run (and accepted recipe run) is linked with `linkRun` (via `labRunFinished`, with LAB_COST_FORECAST on); idempotent, unknown cleanup stays unknown | Review and merge the wiring PR |
| KAN-220 | 41 | Validate model and recipe optimisation recommendations | In Review | Implemented but unverified | moks-cms | #750 0e60198 | 49985867045 ✓ | model-recipe-optimisation | None | Model baselines, allowed regions and the cheaper-equivalents list are empty | Fill the baselines, regions and equivalents |
| KAN-221 | 42 | Protect technical SEO, indexing, search integrations | In Review | Implemented but unverified | moks-cms | #745 9b28437 | 49978210325 ✓ | indexing-protection, indexing | None; only post-release Search Console and GA4 syncs per Jira | INDEXING_SUBMISSIONS_PAUSED unchanged | None |
| KAN-222 | 43 | Detect ranking changes, decay, overlapping intent | In Review | Implemented but unverified | moks-cms | #745 9b28437 | 49978210325 ✓ | seo-attention, seo-intel-* | None | algorithm-changes.json is empty | Fill the algorithm-change list |
| KAN-223 | 44 | Measure AI search visibility, review GEO/AEO | In Review | Implemented but unverified | moks-cms | #750 0e60198 | 49985867045 ✓ | seo-ai-visibility, seo-ai-geo | None | Query set and budget not approved; ambiguous-brands list empty | Approve the query set and budget; fill the ambiguous-brands list |
| KAN-224 | 45 | Distribute content across channels, measure attribution | In Review | Blocked by external dependency | moks-cms | #750 0e60198 | 49985867045 ✓ | content-distribution | None | DISTRIBUTION_LIVE_ADAPTERS off; no channel credentials | Provide channel credentials and approve live delivery |

**PRs that span several phases**
- moks-cms #758 abade62 and #759 38e4609 put the admin settings under KAN-188.
  - #758's run 50019915540 failed; it was covered by #759's run 50025571453 ✓.
- jithendar.com #120 abeee7b turned on the switches; run 50019812279 ✓.
- moks-cms #761 f043b1e: 50044769738 ✓.

**Out of scope:** KAN-225, 226, 227, 228, 229, 230, 231, 232, 233, 234.

## Stale Jira comments

**Comments that say "not deployed", contradicted by successful rollouts**
- KAN-192, KAN-193, KAN-196: latest comments (Dec 17, 07:25 IST) say Phase 19-25 code is not deployed. #735 rolled out in 49884342713.
- KAN-191, KAN-198: say "#735 not deployed".
- KAN-205: comment on #739 (09:15 IST) says not deployed. It was covered by 49970304808.
- KAN-206: says #744 and #746 are not deployed. Both rolled out.
- KAN-208: says "not deployed", and calls k8s #161 a "draft PR". #161 merged at 03:31Z, though it is not applied.
- KAN-209, 210, 218, 219, 220, 222, 223: "not deployed" comments. All have successful rollouts.

**Comments that describe linux-lab as a dedicated, tainted worker**
k8s #174 and #175 replaced this setup. worker-4 now has only `moks.io/gui=true` and no taint.
- KAN-190: the 14:56 comment says "labels and NoSchedule taint as the contract says". The latest comment (16:04) is accurate.
- KAN-193: "linux-lab joined as a tainted worker".
- KAN-192: "probe against joined linux-lab".
- KAN-196: "verifying a draft on linux-lab".
- KAN-191: "capacity once linux-lab joined", and an open binfmt/istio-cni decision. #173 settled that decision, and it is now moot.
- KAN-198: "linux-lab has not joined", listed among the NO-GO reasons.
- KAN-189: the #153 checks "reach linux-lab on next configure run". #174 removed those checks.

**Comments that say the switches stay off**
jithendar.com #120 and moks-cms #758/#759 turned these switches on around 15:34 IST.
- KAN-212, KAN-213: "Lab feature switches stay at their defaults (off)" (13:56 IST).
- KAN-217: the same comment, naming LAB_EVIDENCE_DRAFTS, which is now on.
- KAN-194: still says the switches are off.

**Descriptions with old status lines**
- KAN-143..148 and KAN-150..156 are Done, but their descriptions still say "not started" or "in progress" (Dec 16).
- KAN-149 and KAN-157: descriptions also show old status lines.

**Repo docs (not Jira) that are also stale**
- `docs/engineering/lab-production-readiness.md`: rewritten for D-440 on 2026-12-17 (fixed). The KAN-188 verdict now lives in `docs/engineering/production-readiness.md`.
- `docs/engineering/lab-transformation-progress.md`: says "not deployed", and says capture redaction is not built. Redaction code now exists in `lab_media.py`, `lab_evidence.py` and `media/safety.ts`.

**Still accurate (not stale)**
- KAN-157: "Automated browser tests could not run."

## Consolidated owner actions

1. **Lab placement on worker-4.** Done: #765 merged on the owner's yes and live since 14:47 UTC.
2. **Desktop-only Lab (D-444).**
   - After jithendar.com #124 has rolled seo-agent, delete the retired Lab objects with the commands in its
     `kubernetes/README.md`, "The Lab pods (retired)" (pool, tool cache and its volume, vCluster template, namespaces
     `moks-lab` and `moks-lab-1..4`).
   - Review the D4 desktop egress fix when it is offered.
   - Run the Python vs Go experiment on the desktop.
   - Covers KAN-191 and 198.
3. **Lab LLM key and tooling.**
   - Decide how the Lab LLM key reaches a pod (live Claude Code via LiteLLM).
   - Accept or schedule the remaining items: GNOME helper, RDP responsiveness check, Chromium/AWS CLI/Helm pinning, VS Code seccomp, and worker-4 desktop backups and alerts.
   - Covers KAN-194 and 197.
4. **Monitoring.**
   - Approve SLO targets and apply the Prometheus rules (k8s #163).
   - Create the Alertmanager token and run terraform apply.
   - Import the master ruleset JSON.
   - Covers KAN-157, 206 and 207.
5. **Recovery and validation.**
   - Run the isolated production backup restore (KAN-185).
   - Approve the workload and spend limits for the 72-hour validation (KAN-178, 198).
   - Take the Contabo snapshot.
6. **AWS.**
   - Provide a real sandbox account; apply k8s #161 and #166.
   - Turn on LAB_CLOUD_CREDENTIALS and LAB_CLOUD_PROVISIONING.
   - Approve the first plan and the Python-vs-Go trial.
   - Connect a billing feed and inventory adapter.
   - Covers KAN-208, 209, 210, 213, 214 and 217.
7. **External publishing.**
   - Lab GitHub token plus moks-lab repo access for this project (KAN-216; brief items 8 and 16).
   - Channel credentials plus DISTRIBUTION_LIVE_ADAPTERS (KAN-224).
8. **SEO admin data.**
   - Approve the AI-visibility query set and budget; fill the ambiguous-brands list (KAN-223).
   - Fill `algorithm-changes.json` (KAN-222).
   - Pin model baselines and allowed regions, and fill the cheaper-equivalents list (KAN-220).
   - Accept the competitor-gap and backlink gap, or approve a paid source (KAN-156).
9. **Editorial runs.**
   - Supervised topic finder restart (KAN-186; covers Phases 04-06).
   - Phase 07 evaluation, result due 2026-12-20 (KAN-149).
   - 20-draft human evaluation (KAN-187).
10. **Wiring fixes.** Done in D-446 (branch `claude/project-thread-1ck1y7`): `recordOutcome` and `findReusableEvidence` (KAN-218) and `linkRun` (KAN-219) are called from the Lab run lifecycle, gated by their switches. Review and merge the pull request.
11. **Browser check.** Open the live site and the admin pages yourself: calendar, Lab settings, lineage and governance statuses. Cloudflare blocks automated browsers. Decide whether the 10 governance statuses that exist only in the API are acceptable (KAN-154).
12. **Jira hygiene.** Refresh the stale comments and descriptions listed above. That needs a session with permission to comment.
