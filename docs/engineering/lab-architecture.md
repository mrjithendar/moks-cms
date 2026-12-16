# MOKS Lab architecture: current state, target and migration matrix

Phase 16 of the Lab consolidation (Jira epic KAN-188, story KAN-189, decision D-403). This document records what the
Lab is today, what it should become, and what happens to each existing component. It was written from the source code
of `moks-cms`, `jithendar.com/kubernetes` and `k8s-deployments` on 2026-12-16 and from one measured run on the
`linux-lab` host. Nothing was changed on any host, cluster or production record to write it.

Progress of the phases is tracked in [lab-transformation-progress.md](lab-transformation-progress.md).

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
| D7 | The CMS cannot reach the host (no client code, no secret mounted, egress blocked); the `moks-lab` allow-list relies on cluster SNAT addresses | Section 2.3 F11 | Replaced by the outbound runner (Phases 17 and 18) |

## 4. Target architecture

```
                 K3s (existing)                                         linux-lab VPS (existing)
  ┌───────────────────────────────────────────┐            ┌───────────────────────────────────────────────┐
  │ CMS web app ── Lab admin page (Phase 24)  │            │ Personal desktop (owner, RDP, SSH) — untouched│
  │ seo-agent ── Lab Manager (extended)       │◄── HTTPS ──│ moks-lab-runner (systemd, own slice, no sudo) │
  │   jobs, leases, routing, recipes          │  outbound  │   ├─ automated GUI display (own account)      │
  │ PostgreSQL ── lab_runners, lab_jobs, …    │  only      │   ├─ rootless Podman for untrusted code       │
  │ R2 ── evidence objects (presigned upload) │            │   └─ Playwright browsers (fresh profiles)     │
  │ CrewAI flows ── call the Lab Manager      │            └───────────────────────────────────────────────┘
  │ vCluster / sandbox Jobs — kept where      │
  │   stronger isolation or Kubernetes needed │
  └───────────────────────────────────────────┘
```

- **One Lab Manager.** The existing one is extended; no second scheduler, queue or broker. Jobs move into PostgreSQL
  (fixes F1, F6).
- **One registered runner, many capabilities.** The runner reports only what its probes prove works.
  Registration, heartbeats and the host layout are specified in `lab-runner-protocol.md` (Phase 17, D-404); the
  site holds the registry in table `lab_runner`.
- **Outbound only.** The runner polls the CMS over HTTPS with a per-runner credential; nothing in the cluster connects
  to the VM. No inbound SSH from pods, no Kubernetes agent on the VM, no GitHub Actions runner on the VM.
- **Trust stays in the CMS.** The runner signs nothing that the site trusts. The CMS validates the lease, the attempt,
  the nonce and the evidence checksums, and only then writes the trusted record with its own key.
- **Strict separation.** The personal desktop account, its home directory, display and browser profile are never used
  or read by automation. Automation has its own account, displays, temporary homes and cgroup limits.
- **Routing.** Linux runner first for Linux CLI, GUI and browser work; disposable container on the runner for article
  code; vCluster for Kubernetes tutorials; the Kubernetes sandbox where stronger isolation is needed; never production
  Kubernetes. An unsupported block is reported as unsupported, never silently downgraded.

## 5. Migration matrix

Decision words: **Keep** (unchanged), **Refactor** (changed in place), **Replace** (by the runner, after acceptance),
**Remove** (after acceptance and the owner's explicit approval). No component is removed in Phase 16.

| Component | Purpose | Resources today | Dependencies | Replacement | Risk | Decision | Rollback |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Lab Manager (`lab.py`) | Accept and route runs | Inside seo-agent (250m / 768Mi) | Flows, Job templates | Extended with runner backend and DB jobs | Medium: central path | Refactor | Feature flag back to Job-only routing |
| In-memory pending runs | Track runs in flight | seo-agent memory | Lab Manager | `lab_jobs`, `lab_job_attempts` in PostgreSQL | Medium | Replace | Flag off; additive migrations stay unused |
| Callback route and token | Return results from pods | — | Sandbox runner | Kept for Kubernetes Jobs; runner uses its own credential | Low | Keep | — |
| Sandbox Jobs (`verify=sandbox`) | Run article code in the cluster | Per run, size classes | Dockerfile.lab image | Disposable rootless containers on the runner for compatible blocks; Jobs kept for the rest | Medium | Keep, then reduce | Routing flag |
| `k3s-ro` runner | Read-only cluster commands | Per run | Restricted service account | None (must run in a cluster) | Low | Keep | — |
| vCluster slots | Kubernetes tutorials in isolation | Syncer 1 CPU, CoreDNS limits, quota 2 CPU | vCluster chart | None | Medium: F4 makes synced pods infeasible | Refactor (fix quota) | Revert quota change |
| Emulator pool (14 services) | Cloud and middleware emulators | Up to 7.3 CPU / 11.4 GiB requests when all up; zero when idle | KEDA | Some may run as rootless containers on the runner after Phase 21; decided per service on measured use | Medium | Keep, review in Phase 25 | Manifests restorable from git |
| Emulator sidecars | Small emulators inside a run's pod | Per run | `lab_emulators.toml` | Same set as containers on the runner for runner jobs | Low | Keep | — |
| Browser pool (`lab-pool-browser`) | Headless browser for captures | 1 CPU / 1–2 GiB when up | US proxy, policy | Playwright on the runner (headless and headed) | Medium: proxy and policy must match | Replace after Phase 20 acceptance, remove after owner's yes | Re-enable ScaledObject |
| Browser proxy (US) | Geographic consistency for captures | External VM | Browser | Kept and used by the runner's browsers | Low | Keep | — |
| Tool cache | Reuse downloads | 1 pod always (F5) | R2 copy | Kept; fix scale-to-zero and pin image | Low | Refactor | Revert manifest |
| BuildKit sidecar | Container image builds | Per run, Unconfined | Sandbox Jobs | Rootless Podman builds on the runner for simple builds; sidecar kept otherwise | Medium | Keep, review in Phase 25 | — |
| qemu failover | Other CPU architectures | Per run | Sandbox image | None | Low | Keep | — |
| Lab research Job | Research how to verify a topic | Per run | LiteLLM key | None | Low | Keep | — |
| Demo backend | Local development | None | — | None | Low | Keep | — |
| Evidence entries, attestation v2 | Trusted verification records | — | `SEO_AGENT_TOKEN` | Extended with runner evidence, checksums and server-side validation (Phase 22, with KAN-182) | High: trust model | Refactor | Historical records keep verifying unchanged |
| Re-verification | Freshness of published posts | Scheduled flow | Recordings | Can route to the runner | Low | Keep | — |
| Lab settings section (read-only) | Show Lab settings | — | `/internal/lab/settings` | Folded into the single Lab admin page (Phase 24) | Low | Refactor | Menu flag |
| `/internal/lab/demand` (unauthenticated) | Wake pool emulators | — | Pool | Authenticated (F8) | Low | Refactor | Revert |
| `linux-lab` personal desktop roles | Owner's desktop and access | Desktop slice | — | None | High if touched | Keep (only D2, D3, D5, D6 check fixes) | Revert PR |
| `moks_lab` forced-command account | SSH-in test path for the CMS | Root-owned script | Secret `linux-lab-ssh`, allow-list | Outbound runner; tests move into recipes | Low: not switched on | Replace, remove after owner's yes (Phase 25) | Role stays in git |
| Secret `linux-lab-ssh`, "Lab secrets" workflow | Give the CMS the SSH key and host key | Secret in cluster | `moks_lab` | Runner credential | Low: unused (F11) | Remove after owner's yes (Phase 25) | Re-run the workflow |
| GitHub Actions self-hosted runner on the VM | — | — | — | Not introduced (owner's rule) | — | — | — |

## 6. Capacity plan (to confirm in Phase 19)

- The owner's desktop keeps priority. With 11.7 GiB on the host, today's 10 GiB desktop ceiling leaves about 1.7 GiB
  for the system, Docker, the web desktop and any automation, so automation cannot run safely until the desktop's
  limits are re-measured and re-sized with the owner's approval (proposal: MemoryHigh 6 GiB, MemoryMax 7 GiB, a higher
  CPU weight for the personal slice than for automation).
- Initial runner concurrency: one GUI or browser job and one light CLI job. A job is admitted only when measured free
  memory and CPU cover its declared needs.
- The runner's own slice caps all automation together; each job gets its own transient scope inside it.

## 7. Security model of the target (summary)

- No sudo for the runner or automation accounts; no privileged containers; no Docker socket; rootless Podman only;
  no host mounts other than a per-job work directory; network off or limited per recipe.
- The personal home directory is mode 0700 and the runner unit sets `ProtectHome=yes`; automation never uses the
  personal browser profile or display.
- The runner holds a per-runner credential, revocable from the CMS; it never holds the CMS attestation key, production
  database credentials, Kubernetes credentials or the owner's SSH or RDP secrets.
- Job payloads are signed by the CMS; results carry the lease token, a nonce and artifact checksums; replays and stale
  attempts are rejected.
- Article content and generated code are untrusted. Only approved, versioned recipes run on the host; article code runs
  only in disposable containers. No AI-generated host shell commands.

## 8. Not changed by Phase 16

No code path, Kubernetes object, host configuration, setting, schedule, queued job, published article or production
publishing setting was changed. Editorial automation stays paused as the owner set it on 2026-12-15.
