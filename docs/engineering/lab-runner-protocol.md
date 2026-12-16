# MOKS Lab runner: host layout and protocol (Phase 17, KAN-190)

> **Retired by D-405 (2026-12-16).** Lab execution runs as Kubernetes Jobs on `linux-lab`, joined to K3s as a
> dedicated tainted worker. Nothing below was installed or deployed; the routes answer 410. Kept as history and for
> the probe list, which Phase 19 reuses.
>
> **Replaced by discovery (D-406, KAN-203).** Lab targets are records in the CMS (`lab_target`, migration 0119) and
> linux-lab's state comes from the Kubernetes API and a probe Lab Job; nothing registers or polls. D-406 lists the
> callers of the routes below and the order in which they can be removed safely.

The contract between the runner on the `linux-lab` VPS (`lab-runner/` in this repository), the site that registers it
(`/api/v1/lab/...` in this repository) and the Ansible role that installs it (`moks_lab_runner` in k8s-deployments,
workflow "Linux Lab - Runner Management"). Decision D-404. Job leasing and execution are Phase 18 (KAN-191); this phase
only installs, registers and reports.

## 1. Trust model

- The runner only calls out, over HTTPS, to the site. Nothing connects in to it. It holds one credential of its own
  (`lr_…`), never the site's signing key, an admin session, a Kubernetes credential or a production secret.
- It is registered once with an enrolment key: an ordinary site API key (`jk_…`) with the scope `lab:runner-enroll`,
  which only an admin can create. The workflow passes that key to the runner on standard input for the one `register`
  call; it is never written to the host. The site answers with the runner credential, shown once and stored only as a
  SHA-256 hash.
- There is one runner. Registering again under the same name replaces its credential (the old one stops working at
  once). Registering a second name while another runner is registered is refused (409) until that runner is
  unregistered.
- The runner reports capabilities; the site records them and treats them as claims. Routing (Phase 21) uses only
  capabilities that report `ok: true`, and the evidence of each job (Phase 22) is what is trusted, not the claim.

## 2. HTTP API (site)

All bodies are JSON, all answers are `{"data": …}` or `{"error": {"message": …}}`, nothing is cached. The runner sends
`User-Agent: moks-lab-runner/<version>`.

| Method and path | Credential | Body | Answer |
| --- | --- | --- | --- |
| `POST /api/v1/lab/runners/register` | enrolment key, scope `lab:runner-enroll` | `{name, version, capabilities, host}` | 201 `{runnerId, name, credential, heartbeatSeconds}` |
| `POST /api/v1/lab/runner/heartbeat` | runner credential | `{version, state, capabilities?, host?}` | 200 `{runnerId, name, status, heartbeatSeconds, serverTime}` |
| `GET /api/v1/lab/runner/self` | runner credential | none | 200 `{runnerId, name, status, version, registeredAt, lastHeartbeatAt, capabilities}` |
| `POST /api/v1/lab/runner/unregister` | runner credential | none | 204 |

- `name`: `^[a-z0-9][a-z0-9-]{1,39}$` (the role uses `linux-lab`).
- `version`: the runner's version, at most 40 characters.
- `state`: `active` or `paused`. A paused runner keeps sending heartbeats and takes no jobs.
- `capabilities`: at most 64 of `{id, ok, detail, version?}`; `id` matches `^[a-z0-9][a-z0-9.\-]{1,63}$`, `detail` at most
  200 characters, `version` at most 40.
- `host`: `{os, kernel, arch, cpus, memoryBytes, diskFreeBytes}`. No address, no hostname, no user names.
- Errors: 400 invalid body, 401 unknown or revoked credential, 403 key without the scope, 409 another runner is
  registered, 413 body over 64 KiB, 429 more than 30 calls a minute for one credential.

Stored in the table `lab_runner` (migration 0118): id, name, status (`active`, `paused`, `unregistered`), credential
hash and prefix, version, capabilities, host facts, who registered it (the enrolment key's owner) and when, the last
heartbeat. Every register and unregister is written to the audit log.

## 3. Runner program

Python 3.12 standard library only (`lab-runner/moks_lab_runner`), started as
`/usr/bin/python3 -I /opt/moks-lab-runner/current/moks-lab-runner <command>`, always as the user `moks-runner`.

| Command | What it does | Exit codes |
| --- | --- | --- |
| `preflight` | Checks the configuration, the state directory, that it runs as `moks-runner` and not root, and the probes; reaches the site's `/api/health`. Changes nothing. Prints JSON. | 0 ok, 1 a required check failed |
| `register` | Reads the enrolment key from one line of standard input, registers, writes the credential (mode 0600). | 0, 1, 2 usage |
| `status` | Prints JSON: registered or not, paused or not, version, the last heartbeat it saw. Offline. | 0 |
| `verify` | Runs the probes, calls `self` and sends one heartbeat. | 0 ok, 1 failed, 3 not registered |
| `pause` / `resume` | Writes or removes the `paused` flag, then sends one heartbeat if registered. | 0, 1 |
| `unregister` | Calls `unregister`, then deletes the credential. A 401 counts as already unregistered. | 0, 1, 3 |
| `serve` | The service loop: a heartbeat every `heartbeat_seconds` (with jitter), backing off to at most 5 minutes after errors; stops cleanly on SIGTERM. Exits 3 if not registered. | 0 on SIGTERM |
| `version` | Prints the version. | 0 |

Configuration `/etc/moks-lab-runner/runner.toml` (root:moks-runner, 0640):

```toml
server_url = "https://jithendar.com"
name = "linux-lab"
heartbeat_seconds = 30
state_dir = "/var/lib/moks-lab-runner"
```

`server_url` must be `https://` (plain `http://` only for `127.0.0.1` or `localhost`, for tests). Environment
`MOKS_LAB_RUNNER_CONFIG` overrides the configuration path.

State directory `/var/lib/moks-lab-runner` (moks-runner, 0700): `credential` (0600), `paused` (flag),
`last_heartbeat.json`.

Probes (capability ids): `linux.cli` (always), `lang.python3`, `lang.node`, `tool.git`, `container.podman.rootless`
(`podman info` as the runner user reports rootless), `gui.xvfb` (`Xvfb` present), `browser.chromium`,
`browser.firefox`. A missing tool is `ok: false` with the reason, never an error. Later phases add probes; none of them
reads the personal desktop account, its home or its display.

## 4. Host layout (role `moks_lab_runner`)

- User and group `moks-runner`: system account, home `/var/lib/moks-lab-runner`, shell `/usr/sbin/nologin`, no
  password, no SSH key, not in `sudo`, `adm` or any desktop group.
- Code: `/opt/moks-lab-runner/releases/<release>` (root-owned copy of `lab-runner/`, `<release>` = the first 12
  characters of the moks-cms commit), symlinks `current` and `previous`. The three newest releases are kept.
- Unit `moks-lab-runner.service` (`serve`), in `moks-lab.slice`, `Restart=on-failure`,
  `ConditionPathExists=/var/lib/moks-lab-runner/credential`, hardened: `NoNewPrivileges`, `ProtectSystem=strict`,
  `ProtectHome=yes`, `PrivateTmp`, `PrivateDevices`, `ReadWritePaths=/var/lib/moks-lab-runner`, empty capability
  bounding set, `RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6`. Phase 19 relaxes only what rootless Podman and the
  automation display need, and records why.
- `moks-lab.slice`: `MemoryHigh`, `MemoryMax`, `CPUQuota`, `TasksMax` from role defaults (small for Phase 17; the
  owner approves the job limits in Phase 19). The personal desktop's slice is not changed.

## 5. Workflow actions ("Linux Lab - Runner Management", k8s-deployments)

`preflight` (read only) · `install` · `configure` · `register` · `status` (read only) · `verify` · `restart` ·
`upgrade` · `rollback` · `pause` · `resume` · `unregister` · `uninstall`. `install` and `upgrade` take a moks-cms ref;
`upgrade` keeps the running release as `previous` and switches back by itself if `verify` fails afterwards.
`uninstall` needs a typed confirmation, unregisters first when it can, and removes only what the role created. The
enrolment key secret is read by the `register` step only.
