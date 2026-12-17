# MOKS Lab architecture: current state, target and migration matrix

Phase 16 of the Lab consolidation (Jira epic KAN-188, story KAN-189, decision D-403). This document records what the
Lab is today, what it should become, and what happens to each existing component. It was written from the source code
of `moks-cms`, `jithendar.com/kubernetes` and `k8s-deployments` on 2026-12-16 and from one measured run on the
`linux-lab` host. Nothing was changed on any host, cluster or production record to write it.

Progress of the phases is tracked in [lab-transformation-progress.md](lab-transformation-progress.md).

> **Plan changed on 2026-12-16 (D-405, KAN-188 rewritten by the owner).** Sections 2 and 3 are the Phase 16 audit, kept
> **Update 2026-12-17 (D-440, KAN-188).** The Lab VM rejoined the cluster as `worker-4`, an ordinary K3s worker that
> also runs normal workloads, with the label `moks.io/gui=true` and no taint. Lab Jobs now select
> `kubernetes.io/hostname=worker-4` and `moks.io/gui=true`, carry no Lab toleration, and the Lab Manager checks the
> node's own name. Where the sections below say "dedicated", "tainted" or `moks.io/workload=lab`, read worker-4 by name
> and the GUI label. The target id `linux-lab` is kept in the CMS for history.
>
> as a dated snapshot. Sections 4 to 7 now describe the new target: the Lab runs as Kubernetes Jobs on `linux-lab`,
> joined to the existing K3s cluster as a dedicated, tainted worker. The standalone runner of D-403 and D-404 is
> retired, not deleted.

## 1. Scope and sources

| Area | Where it lives | Read for this audit |
| --- | --- | --- |
| Lab Manager, sandbox runner, evidence, attestation | `moks-cms/seo-agent/app/execution/`, `seo-agent/app/lab_*.py`, `seo-agent/app/flows/lab_verify.py`, `reverify.py` | Yes |
| Lab display in the CMS | `src/lib/editorial/verification-summary.ts`, `lab-transcript.ts`, `reverify.ts`, `src/app/admin/settings/sections/lab.tsx` | Yes |
| Lab Kubernetes objects | `jithendar.com/kubernetes/seo-agent-40-…`, `-42-lab-vcluster`, `-45-lab-tool-cache`, `-55-lab-pool`, `flow-runs-10-access`, `flow-runs-20-moks-lab` | Yes |
| `linux-lab` host automation | `k8s-deployments/contabo-k3s/ansible` (roles `linux_desktop`, `linux_lab_rdp`, `linux_lab_web`, `moks_lab`), workflows `linux-lab-desktop.yml`, `lab-secrets.yml` | Yes |
| `linux-lab` measured state | Configure run of the "Linux Lab - Desktop Management" workflow, 2026-12-16 14:16 UTC (read-only health section) | Yes |
| `jithendar-worker-3` | Excluded by the owner | No |

## 2. Current state: the Lab inside the CMS and Kubernetes

The Lab verifies the commands and code in an article by running them, records what happened, and lets the CMS show
"how we tested this". Every execution today happens on the k3s cluster.

### 2.1 Components

| Component | What it does | Where |
| --- | --- | --- |
| Lab Manager (`LabManager`) | Accepts a run from a flow, picks a backend, starts a Kubernetes Job from a template, waits for the callback, keeps pending runs in process memory | `seo-agent/app/execution/lab.py` (1,574 lines), `main.py` routes `/internal/lab/run`, `/internal/lab/callback`, `/internal/lab/demand`, `/internal/lab/settings` |
| Sandbox runner | Runs inside the Job's pod: executes the fenced block, records transcript, screenshots and GIFs, posts the result to the callback with a one-time token | `seo-agent/app/lab_runner.py`, image `seo-agent/Dockerfile.lab` |
| Read-only cluster runner (`k3s-ro`) | Runs read-only `kubectl` blocks against the cluster with a restricted service account | Job template, `flow-runs-10-access.yaml` |
| vCluster slots | A virtual cluster per run for Kubernetes tutorials, slots `moks-lab-1` to `moks-lab-4` | `lab_vcluster.py`, `seo-agent-42-lab-vcluster.yaml`, `flow-runs-20-moks-lab.yaml` |
| Emulator pool | 15 Deployments scaled to zero by KEDA (LocalStack, GCP emulator, Kafka, Redpanda, NATS, RabbitMQ, Elasticsearch, OpenSearch, ClickHouse, Keycloak, Dex, OpenLDAP, Prometheus, OpenTelemetry, browser) | `lab_pool.py`, `seo-agent-55-lab-pool.yaml` |
| Emulator sidecars | Small emulators (moto, postgres and others) added to the sandbox pod | `lab_emulators.py`, `app/data/lab_emulators.toml` |
| Browser | `lab-pool-browser`: Playwright run-server with a managed policy (downloads blocked, en-US, visit log), egress through a US proxy | `seo-agent/lab/browser/server.js`, pool manifest |
| Tool cache | Caches downloaded tools and packages, copy in R2 | `lab_tools.py`, `lab_packages.py`, `seo-agent-45-lab-tool-cache.yaml` |
| Image builds | BuildKit sidecar for blocks that build container images | `lab_build.py` |
| qemu failover | Runs a block under qemu for another CPU architecture | `lab_qemu.py` |
| Interactive sessions and markers | Multi-step sessions and expected-output markers | `lab_session.py`, `lab_markers.py` |
| Lab research | A research Job with its own LiteLLM key for investigating how to verify a topic | `lab_research.py` |
| Demo backend | Local, in-process backend for development | `lab_demo.py` |
| Limits | Size classes, `needs_outside()`, run caps | `lab_limits.py`, `config.py` `SEO_LAB_*` |
| Evidence and attestation | Builds evidence entries and attestation v2 records, stored in the draft document | `evidence.py`, `verification_record.py` |
| Re-verification | Replays recorded runs for published posts | `flows/reverify.py`, table `seo_post_reverify` |
| Display | Verification summary, transcript and re-verify state in the editor and on the site; read-only Lab settings section | `src/lib/editorial/…`, `src/app/admin/settings/sections/lab.tsx` |
| Metrics | `seo_lab_*` counters (seo-agent), `moks_lab_attestation_failures_total` (web app) | `seo-agent/app/metrics.py`, `src/lib/metrics.ts` |

### 2.2 Data

There are no Lab tables. Evidence lives in `seo_drafts.document` (JSONB keys `lab_evidence`, `lab_transcript`,
`verification_records`); captures are stored in R2 through the media library; flow runs use `seo_flow_runs`,
`seo_flow_run_steps` and `seo_flow_run_logs`; re-verification uses `seo_post_reverify`; admin actions go to `audit_log`.

### 2.3 Findings in the CMS and cluster Lab

| Id | Finding | Evidence | Impact |
| --- | --- | --- | --- |
| F1 | Pending Lab runs are held in process memory and are lost when seo-agent restarts | `LabManager` in `lab.py` | A restart mid-run loses the result; the flow times out |
| F2 | Attestation v2 is an HMAC keyed from `SEO_AGENT_TOKEN`, which the web app also holds | `verification_record.py` (`attest_run`, key derivation) | The web app could forge a record; the subject is chosen by the caller; re-verify freshness is not signed. KAN-182 covers part of this |
| F3 | gVisor (`runsc`) is not configured anywhere; sandbox pods use the default runtime | Job templates, no RuntimeClass | Untrusted code isolation is a container, not a sandbox (KAN-132 open) |
| F4 | The vCluster slot quota (`limits.cpu: 2`) is smaller than syncer plus CoreDNS limits | `flow-runs-20-moks-lab.yaml`, `seo-agent-42-lab-vcluster.yaml` | Synced pods in a slot cannot be scheduled |
| F5 | The tool cache never scales to zero (`cooldownPeriod` left as `SET-ME`, `:latest` image) | `seo-agent-45-lab-tool-cache.yaml` | One pod always running; unpinned image |
| F6 | Caps for browser, emulator and large runs are per seo-agent replica | `lab_limits.py`, `config.py` | Two replicas double the real limit |
| F7 | `LAB_CALLBACK_TOKEN` and `LAB_KUBECONFIG` are plain environment values in Job specs | Job templates | Visible to anyone who can read Jobs in the namespace |
| F8 | `/internal/lab/demand` is not authenticated | `main.py` | Anyone in the cluster network can wake pool emulators |
| F9 | Two tools in the sandbox image are downloaded without a checksum | `seo-agent/Dockerfile.lab` (freeze, agg) | Supply-chain risk at build time |
| F10 | No Lab alert rules, ServiceMonitors or dashboards are in the repositories | Search of all four repositories | Lab failures are noticed only in flow runs |
| F11 | The Secret `linux-lab-ssh` is not used by any manifest, and seo-agent egress allows port 443 only | `lab-secrets.yml`, `seo-agent-40-seo-agent.yaml` NetworkPolicy | No pod can reach `linux-lab` today; the SSH path is unused |

## 3. Current state: the `linux-lab` host

A standalone VPS (not a Kubernetes node), managed only by Ansible from `k8s-deployments`.

### 3.1 What runs there

| Part | Managed by | Notes |
| --- | --- | --- |
| GNOME desktop for the owner's account, xrdp on loopback | role `linux_desktop` | Personal use. Desktop user slice: MemoryMax 10 GiB, CPUQuota 500 %, TasksMax 4096 |
| Direct RDP on the public port, allow-list only | role `linux_lab_rdp` | nftables table plus a systemd socket and `systemd-socket-proxyd` in front of the loopback xrdp |
| Browser desktop (Guacamole, guacd, cloudflared) | role `linux_lab_web` | Docker Compose on host network, published through a Cloudflare Tunnel behind Cloudflare Access |
| `moks-lab` account | role `moks_lab` | Forced-command SSH key; `/usr/local/sbin/moks-lab-run` allows `list` and `run <name>` (tests `smoke`, `desktop`). Installed by `moks-lab-install`; not switched on in the CMS |
| Docker | role `linux_lab_web` | Only for the web desktop stack |

### 3.2 Measured baseline (2026-12-16 14:16 UTC, configure run, read-only checks)

| Measure | Value |
| --- | --- |
| OS | Ubuntu 24.04, x86_64 |
| CPU | 6 vCPU, no GPU (llvmpipe rendering) |
| Memory | 11.7 GiB total, 10.3 GiB available |
| Disk `/` | 95.8 GiB, 89.5 GiB free, 98.5 % inodes free |
| Load average | 0.42, 0.18, 0.12 |
| Desktop slice | MemoryMax 10 GiB, CPU 5 s/s, TasksMax 4096; throttled in 0 of 10,216 periods; 0 OOM kills |
| Sessions | 2 GNOME sessions for the owner's account |
| Network listeners | xrdp on loopback; RDP allow-list socket on the public interface; SSH |
| Host firewall (ufw) | Inactive, 0 rules (nftables table of `linux_lab_rdp` is separate) |
| RDP login test | Passed, including reconnect |

One measurement is not a capacity plan: Phase 19 re-measures with the owner's desktop in use before any limit changes.

### 3.3 Defects in the host automation

| Id | Defect | Where | Fix |
| --- | --- | --- | --- |
| D1 | The RDP allow-list step decides from whether the secret is set, not from what is on the host; the secret is passed to a step that runs with `--diff` | `linux-lab.yml` (allow flag), workflow | Tracked in Jira (owned by the desktop thread's workflow) |
| D2 | The `moks-lab` desktop test fails when the public RDP allow-list listener exists | `roles/moks_lab/files/tests/desktop` | Phase 16 PR in `k8s-deployments` |
| D3 | The Guacamole check counts sockets instead of ports, misses loopback addresses written with `%lo`, and can race the container start | `roles/linux_lab_web/tasks/checks.yml` | Phase 16 PR |
| D4 | Host identity is trust-on-first-use in both workflows (`StrictHostKeyChecking=accept-new`, `ssh-keyscan`) | `linux-lab-desktop.yml`, `lab-secrets.yml` | Phase 16 PR: optional pinned host key; a warning when not set |
| D5 | The health check verifies only MemoryMax and TasksMax; Docker, the web stack and `moks-lab` tests have no limits; 10 of 11.7 GiB for the desktop leaves little for anything else | `roles/linux_desktop/tasks/healthcheck.yml`, `resources.yml` | Phase 16 PR verifies every configured limit; re-sizing is Phase 19 with the owner's approval |
| D6 | The reconnection test can pass with zero displays and does not fail on a tunnel timeout; with xrdp `MaxSessions 2` and two owner sessions, the test user can be refused | `contabo-k3s/desktop-session-test.sh`, `sesman.ini.j2` | Phase 16 PR |
| D7 | The CMS cannot reach the host (no client code, no secret mounted, egress blocked); the `moks-lab` allow-list relies on cluster SNAT addresses | Section 2.3 F11 | Replaced by Lab Jobs on the `linux-lab` worker (Phases 17.1 and 18, D-405) |

## 4. Target architecture (D-405)

```
                        Contabo K3s cluster (existing)
  ┌──────────────────────────────────────────┐        ┌──────────────────────────────────────────────────┐
  │ Management nodes (server, worker-1, -2)  │        │ linux-lab (existing GNOME VPS, joined as agent)   │
  │ CMS web app ── Lab page (Phase 24)       │        │ labels  moks.io/workload=lab, gui=true,           │
  │ seo-agent ── Lab Manager                 │  Jobs  │         platform=linux                            │
  │   targets, routing, recipes (19 to 21)   │ ─────► │ taint   moks.io/dedicated=lab:NoSchedule          │
  │ PostgreSQL ── flow records, evidence     │        │ kubelet system-reserved for the owner's desktop   │
  │ R2, LiteLLM, CrewAI, monitoring          │        │ Lab Jobs in namespace moks-lab (no token, no      │
  │ worker-3 ── untouched, excluded          │        │   Secrets or ConfigMaps, restricted Pods)         │
  └──────────────────────────────────────────┘        │ Personal GNOME, SSH, RDP, Guacamole, tunnel ──    │
                                                      │   outside Kubernetes, never used by automation    │
                                                      └──────────────────────────────────────────────────┘
```

- **One scheduler.** The existing Lab Manager creates Kubernetes Jobs, as it does today. There is no runner program on
  the VM, no registration API, no polling, no heartbeats and no second queue (D-405 retires them).
- **One execution worker.** Every Lab Job, retry and helper carries the three `moks.io/` labels and the toleration
  `moks.io/dedicated=lab:NoSchedule`, and admission rejects any Lab Pod that would land elsewhere (Phase 20, KAN-193).
  Management stays on the other nodes; nothing else tolerates the taint except reviewed system DaemonSets.
- **No fallback.** When `linux-lab` is NotReady, cordoned or full, Lab work waits in the durable flow records and an
  alert fires. It never runs on production workers and is never silently downgraded.
- **Explicit join.** The cluster's Terraform names `linux-lab` explicitly (dedicated-worker mode); it never takes the VM
  over, reinstalls it or changes its public address. Preflight, join, verify and leave are separate actions of the
  "Linux Lab - Worker Management" workflow, and the live join needs the owner's recorded approval (Phase 17.1).
- **Kubernetes controls replace the runner's trust model** (Phase 18, KAN-191): allowlisted reads through `k3s-ro`;
  separate reader, operator and tokenless executor identities; operator writes only in `moks-lab`; no access to Secrets
  or ConfigMaps, directly or through mounts, environment, projected volumes or other service accounts.
- **Trust stays in the CMS.** Lab Jobs sign nothing the site trusts; signed evidence extends attestation v2 (Phase 22).
- **Strict separation.** The owner's account, home directory, display, browser profile, SSH, RDP, Guacamole and tunnel
  are outside Kubernetes. Lab Pods cannot mount host paths, use host namespaces or reach the runtime socket.
- **Routing.** CLI, browser and GUI work goes to `linux-lab`; vCluster stays for Kubernetes tutorials; never production
  Kubernetes for destructive tests. Windows is a future external target only; EKS is deferred.

## 5. Migration matrix

Decision words: **Keep** (unchanged), **Refactor** (changed in place), **Replace** (by Kubernetes Jobs on `linux-lab`,
after acceptance), **Remove** (after acceptance and the owner's explicit approval). Updated for D-405 on 2026-12-16;
nothing has been removed.

| Component | Purpose | Resources today | Dependencies | Replacement | Risk | Decision | Rollback |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Lab Manager (`lab.py`) | Accept and route runs | Inside seo-agent (250m / 768Mi) | Flows, Job templates | Kept; Jobs pinned to `linux-lab` by labels, toleration and admission; targets in the CMS (Phases 19, 20) | Medium: central path | Refactor | Routing flag back to today's node placement |
| In-memory pending runs | Track runs in flight | seo-agent memory | Lab Manager | Durable flow records already in PostgreSQL; Jobs reconciled after restarts (Phase 20) | Medium | Replace | Flag off |
| Callback route and token | Return results from pods | — | Sandbox runner | Kept for every Lab Job | Low | Keep | — |
| Sandbox Jobs (`verify=sandbox`) | Run article code in the cluster | Per run, size classes | Dockerfile.lab image | Same Jobs, scheduled on `linux-lab` | Medium | Refactor (placement) | Routing flag |
| `k3s-ro` runner | Read-only cluster commands | Per run | Restricted service account | Extended with allowlisted reads, own reader identity (Phase 18) | Low | Refactor | Revert RBAC change |
| vCluster slots | Kubernetes tutorials in isolation | Syncer 1 CPU, CoreDNS limits, quota 2 CPU | vCluster chart | None | Medium: F4 makes synced pods infeasible | Refactor (fix quota) | Revert quota change |
| Emulator pool (14 services) | Cloud and middleware emulators | Up to 7.3 CPU / 11.4 GiB requests when all up; zero when idle | KEDA | Decided per service on measured use; may move to `linux-lab` | Medium | Keep, review in Phase 25 | Manifests restorable from git |
| Emulator sidecars | Small emulators inside a run's pod | Per run | `lab_emulators.toml` | Same, inside Lab Pods on `linux-lab` | Low | Keep | — |
| Browser pool (`lab-pool-browser`) | Headless browser for captures | 1 CPU / 1–2 GiB when up | US proxy, policy | Playwright Jobs on `linux-lab`, headless and headed (Phase 21) | Medium: proxy and policy must match | Replace after acceptance, remove after owner's yes | Re-enable ScaledObject |
| Browser proxy (US) | Geographic consistency for captures | External VM | Browser | Kept and used by Lab browser Jobs | Low | Keep | — |
| Tool cache | Reuse downloads | 1 pod always (F5) | R2 copy | Kept; fix scale-to-zero and pin image | Low | Refactor | Revert manifest |
| BuildKit sidecar | Container image builds | Per run, Unconfined | Sandbox Jobs | Reviewed against Phase 18 admission (no privileged Pods) | Medium | Keep, review in Phase 18 | — |
| qemu failover | Other CPU architectures | Per run | Sandbox image | None | Low | Keep | — |
| Lab research Job | Research how to verify a topic | Per run | LiteLLM key | None | Low | Keep | — |
| Demo backend | Local development | None | — | None | Low | Keep | — |
| Evidence entries, attestation v2 | Trusted verification records | — | `SEO_AGENT_TOKEN` | Extended with signed Lab evidence and server-side validation (Phase 22, with KAN-182) | High: trust model | Refactor | Historical records keep verifying unchanged |
| Re-verification | Freshness of published posts | Scheduled flow | Recordings | Routes to `linux-lab` like other Lab Jobs | Low | Keep | — |
| Lab settings section (read-only) | Show Lab settings | — | `/internal/lab/settings` | Folded into the single Lab admin page (Phase 24) | Low | Refactor | Menu flag |
| `/internal/lab/demand` (unauthenticated) | Wake pool emulators | — | Pool | Authenticated (F8) | Low | Refactor | Revert |
| `linux-lab` personal desktop roles | Owner's desktop and access | Desktop slice | — | None | High if touched | Keep (only D2, D3, D5, D6 check fixes) | Revert PR |
| `moks_lab` forced-command account | SSH-in test path for the CMS | Root-owned script | Secret `linux-lab-ssh`, allow-list | Lab Jobs on the worker; tests move into recipes | Low: not switched on | Replace, remove after owner's yes (Phase 25) | Role stays in git |
| Secret `linux-lab-ssh`, "Lab secrets" workflow | Give the CMS the SSH key and host key | Secret in cluster | `moks_lab` | None needed (Kubernetes scheduling) | Low: unused (F11) | Remove after owner's yes (Phase 25) | Re-run the workflow |
| `linux-lab` as K3s agent | Dedicated execution worker | Whole VM minus kubelet reservations for the desktop | Private network, API on 6443, flannel | — (new) | High: owner's desktop shares the VM | Keep (new, Phase 17.1, joined only with the owner's approval) | Worker Management leave: cordon, drain, uninstall agent, restore config |
| Runner program `lab-runner/` (Phase 17) | Standalone systemd runner | None: never installed | Registration API | Kubernetes Jobs on `linux-lab` | Low | Remove after parity and owner's yes; retired now (D-405), probes kept as reference | Revert D-405 PR |
| Runner registration API `/api/v1/lab/runners/*` | Register and heartbeat a runner | None | `lab_runner`, scope `lab:runner-enroll` | None | Low | Replace: answers 410 (D-405), code kept | Set `LAB_RUNNER_API_ENABLED=1` or revert |
| Table `lab_runner` (migration 0118) | Runner registry | Empty | Registration API | Execution targets (Phase 19, KAN-192) | Low | Refactor in Phase 19, no destructive reversal | Migration history kept |
| Workflow "Linux Lab - Runner Management", role `moks_lab_runner` | Install and manage the runner | None: never run against the host | `linux-lab` SSH key | Workflow "Linux Lab - Worker Management" | Low | Replace: reduced to status and uninstall (Phase 17.1) | Revert k8s-deployments PR |
| Desktop guard in `linux-lab.yml` (standalone mode) | Keep k3s off the desktop VM | — | Inventory | Explicit `linux_lab_mode` with a dedicated-worker mode | Medium | Refactor (Phase 17.1) | Mode back to standalone |
| GitHub Actions self-hosted runner on the VM | — | — | — | Not introduced (owner's rule) | — | — | — |

## 6. Capacity plan (to measure in Phase 18)

- The owner's desktop keeps priority. `linux-lab` has 6 CPUs and 11.7 GiB; the desktop slice today allows up to 10 GiB
  and 5 CPUs. The kubelet on `linux-lab` reserves capacity for the desktop and the system with `system-reserved`
  (provisional: 3.5 CPUs and 8 GiB, so roughly 2.5 CPUs and 3.5 GiB are allocatable to Lab Pods), set at join time and
  re-measured with a personal RDP session active in Phase 18.
- A `ResourceQuota` and `LimitRange` in `moks-lab` cap all Lab Pods together; at most one GUI job runs at a time.
- System DaemonSets that tolerate every taint (flannel, kube-proxy equivalents, monitoring agents) count against the
  same allocatable space and are reviewed in Phase 18 before Lab Jobs are admitted.

## 7. Security model of the target (summary)

- Lab Pods run tokenless (`automountServiceAccountToken: false`) in `moks-lab` as non-root with a read-only root
  filesystem where possible; admission rejects privileged Pods, host namespaces, `hostPath`, runtime sockets, added
  capabilities and Pods that reference Secrets or ConfigMaps or another service account.
- Separate identities: a reader (allowlisted reads, extending `k3s-ro`), an operator (creates approved workloads and
  ClusterIP services only in `moks-lab`) and the tokenless executor. None can change RBAC or exec into production Pods.
- Network policies limit Lab Pods to what a recipe declares; no access to the cluster API, databases or management
  services.
- The owner's home directory, display, browser profile, SSH and RDP stay outside Kubernetes and are never mounted.
- Article content and generated code are untrusted and run only inside Lab Pods; approved, pinned recipes only.
- No GitHub self-hosted runner on the VM. The CMS attestation key never reaches a Lab Pod.

## 8. Not changed by Phase 16

No code path, Kubernetes object, host configuration, setting, schedule, queued job, published article or production
publishing setting was changed. Editorial automation stays paused as the owner set it on 2026-12-15.
