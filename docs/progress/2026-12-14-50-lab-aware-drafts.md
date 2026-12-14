## Drafts use the lab: docker shim, build and emulator notes, unverified warning (D-279, KAN-119, 2026-12-14)

- Lab image: the docker/podman shim is on PATH in every sandbox run; probes answer truthfully, builds go to BuildKit,
  `docker run` and the rest exit 125 "not available in the lab".
- Verification runs `docker build` / `docker buildx build` blocks when the BuildKit sidecar is set up.
- Writer note: build part from live settings (sidecar, tool cache mirror, qemu); every emulator with its env and a
  connect example from lab_emulators.toml / lab_pool.py; `lab:emulators=name` picks sidecars too.
- Draft flag "No command was verified in the lab" (warning) when shell blocks exist and none passed.
- web.dev and developer.chrome.com on the official docs list.
- Next: after the release, a live sandbox build check and Regenerate of the BuildKit and Keycloak drafts.
