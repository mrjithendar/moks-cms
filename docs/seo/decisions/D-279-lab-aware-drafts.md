## D-279 Drafts use the lab: docker shim, build note from settings, emulator env, "nothing verified" warning (KAN-119, 2026-12-14)

- **Why.** Lab verification was on, the BuildKit sidecar (D-239, D-262) and the shared emulators (D-238) were set up,
  yet the BuildKit multi-arch draft (run 85716d46) and the Keycloak SSO draft (run 8f36bd28) reached
  `content_validated` with 0 commands verified. The writer's note still said "do not tag docker run/build"; its probes
  `docker version` / `docker buildx version` got 127 (no `docker` on PATH outside a build run) and it gave up; the
  emulators were listed by name only, so it tried to start Keycloak with docker; and "nothing ran" was only a log line.
  The INP topic failed research because web.dev did not count as official.
- **Docker shim (owner: yes).** `seo-agent/lab/docker-build` (`app/execution/lab_build.py main`) is on PATH in every
  sandbox run (`Dockerfile.lab` appends `/opt/lab-build/bin`). `docker version`, `--version`, `-v`,
  `docker buildx version` answer that this is a BuildKit-backed shim (`lab-shim`), with no Docker daemon, and say
  whether the run has the BuildKit sidecar. `docker build`, `docker buildx build`, `docker image build` and
  `podman build` (with `--platform`, also a list) run as `buildctl build` on the sidecar; `--load`/`--push`/`--output`
  are accepted and named as ignored. `docker run`, `compose`, `buildx create/use/ls` and every other subcommand exit
  125 with "not available in the lab". A build in a run without the sidecar exits 125 and says so.
- **Probe and the sidecar.** A probe alone does not attach the sidecar: it needs no builder, and BuildKit costs a
  rootless pod's memory and start time for nothing. `needs_build()` is unchanged, so a line that probes and builds
  (`docker buildx version && docker buildx build …`) gets the sidecar because it builds.
- **Verification tries builds.** `needs_outside(..., can_build=)`: with the sidecar set up (SEO_LAB_BUILD_MEMORY_LIMIT
  and SEO_LAB_BUILD_STATE_SIZE), an image build in a sandbox block is run, not "can't verify"; `docker run` in the
  same line still is. `docker buildx version` counts as a version probe.
- **Writer note from live settings** (`lab_verify._build_note`): builds allowed (`docker buildx build --platform …`,
  `buildctl build`), base images through the tool cache registry mirror (D-267) when SEO_LAB_TOOL_CACHE_URL is set,
  arm64 steps under the cluster's qemu handlers when SEO_LAB_FAILOVER has `qemu` (D-264), `docker run` not
  available, write the Dockerfile in the block. With the sidecar off, the note says builds cannot be verified.
- **Emulators.** Each sidecar emulator (`app/data/lab_emulators.toml`, new `example`) and shared-pool emulator
  (`lab_pool.POOL`, new `example`) is listed with its env (values up to 48 characters shown, longer ones named) and
  one connect example, generated from those lists. The note says a run gets an emulator only when the command
  mentions it or carries `lab:emulators=name`, never by starting one with docker. `lab:emulators=` in the command now
  picks sidecars too (before: pool only; sidecars needed the `emulators=` fence attribute). A test checks every
  example selects its own emulator.
- **Nothing verified = warning (owner: not blocking).** When lab verification is on, the draft has shell blocks and no
  command passed in the lab (none marked, or every marked one failed, was refused or could not run), the first
  fact-check flag is "No command was verified in the lab" (severity warning), which the editor can Mark fixed
  (D-198, D-203). Not added when the lab is off or did not answer (that has its own flag).
- **Official sources.** web.dev and developer.chrome.com are on the built-in docs allowlist (seo-agent `config.py`
  and `src/lib/seo-agent/config.ts`), for web performance and Core Web Vitals topics.
- **Checks.** `tests/test_lab_aware_drafts.py`; the lab image smoke test runs `docker version && docker buildx
  version && ! docker run alpine`.
