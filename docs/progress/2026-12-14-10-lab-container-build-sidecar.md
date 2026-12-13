## Lab: rootless BuildKit sidecar for docker build lines (D-239, KAN-100, 2026-12-14)

- `seo-agent/app/execution/lab_build.py`: `BuildSidecar`, `needs_build`, `add_build_sidecar`, `docker_to_buildctl` (shim).
- `seo-agent/app/execution/lab.py`: `build_lab_job(build_sidecar=…)`, `LabManager(build_sidecar=…)`.
- `seo-agent/app/config.py`, `seo-agent/app/main.py`: SEO_LAB_BUILD_IMAGE, _MEMORY_LIMIT, _STATE_SIZE, _CPU_LIMIT (all empty = off).
- `seo-agent/app/lab_runner.py`: LAB_BUILD_PATH first on PATH.
- `seo-agent/Dockerfile.lab`, `seo-agent/lab/docker-build`: the docker/podman shim at /opt/lab-build/bin.
- Tests: `seo-agent/tests/test_lab_build.py`.
