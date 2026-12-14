"""The lab's container-build sidecar (D-239, KAN-100): rootless BuildKit for `docker build` lines, off until set up."""

from __future__ import annotations

from typing import Any

import pytest

from app.execution.lab import build_lab_job
from app.execution.lab_build import BUILDKIT_ADDR, BuildSidecar, docker_to_buildctl, needs_build

IMAGE = "docker.io/moby/buildkit@sha256:" + "0" * 64
ON = BuildSidecar(image=IMAGE, memory_limit="1Gi", state_size="2Gi")
TEMPLATE = {"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "lab:{build}", "volumeMounts": [{"name": "tmp", "mountPath": "/tmp"}]}], "volumes": [{"name": "tmp", "emptyDir": {}}]}}}}
KW = {"job_name": "seo-lab-x", "namespace": "jithendar", "capture": "none", "callback_url": "http://cb", "callback_token": "t", "deadline_s": 60, "ttl_s": 60}


@pytest.mark.parametrize(
    ("command", "builds"),
    [
        ("docker build -t app .", True),
        ("cd app && docker buildx build --platform linux/amd64 .", True),
        ("podman build .", True),
        ("buildctl build --frontend dockerfile.v0", True),
        ("docker image build .", True),
        ("docker run --rm alpine", False),
        ("docker ps", False),
        ("echo docker build", False),
        ("kubectl get po", False),
    ],
)
def test_only_commands_that_build_an_image_need_the_sidecar(command: str, builds: bool) -> None:
    assert needs_build(command) is builds


def _pod(job: dict) -> dict:
    return job["spec"]["template"]["spec"]


def test_a_sandbox_build_gets_rootless_buildkit_never_privileged() -> None:
    pod = _pod(build_lab_job(TEMPLATE, mode="sandbox", command="docker build -t x .", build_sidecar=ON, **KW))
    names = [c["name"] for c in pod["initContainers"]]
    assert names == ["buildctl-copy", "buildkitd"]
    bk = pod["initContainers"][1]
    assert bk["restartPolicy"] == "Always" and bk["image"] == IMAGE
    sc = bk["securityContext"]
    assert sc["privileged"] is False and sc["runAsUser"] == 1000
    assert sc["seccompProfile"] == {"type": "Unconfined"} and sc["appArmorProfile"] == {"type": "Unconfined"}
    assert sc["runAsNonRoot"] is True and sc["capabilities"] == {"drop": ["ALL"], "add": ["SETUID", "SETGID"]}
    assert bk["resources"]["limits"] == {"memory": "1Gi"}
    assert {"name": "build-state", "emptyDir": {"sizeLimit": "2Gi"}} in pod["volumes"]
    # overlayfs, not the slow native copy: BuildKit runs in a state dir it owns with its own group, no setgid (D-271)
    assert "--oci-worker-snapshotter=overlayfs" in bk["args"]
    cmd = bk["command"]
    assert cmd[:2] == ["sh", "-c"] and cmd[3] == "/home/user/.local/share/buildkit/state"
    assert 'chgrp "$(id -g)" "$0"' in cmd[2] and 'chmod g-s "$0"' in cmd[2]
    assert cmd[2].endswith('exec rootlesskit buildkitd --root "$0" "$@"')
    assert {"name": "build-state", "mountPath": "/home/user/.local/share/buildkit"} in bk["volumeMounts"]
    lab = pod["containers"][0]
    env = {e["name"]: e.get("value") for e in lab["env"]}
    assert env["BUILDKIT_HOST"] == BUILDKIT_ADDR == "tcp://127.0.0.1:1234"
    assert env["LAB_BUILD_PATH"].split(":") == ["/opt/lab-build/bin", "/lab-build/bin"]
    assert "securityContext" not in lab  # the lab container keeps the template's settings


@pytest.mark.parametrize(
    ("mode", "command", "sidecar"),
    [
        ("sandbox", "docker build .", BuildSidecar()),  # not set up: off
        ("sandbox", "docker build .", BuildSidecar(image=IMAGE, memory_limit="1Gi")),  # no state size: off
        ("sandbox", "docker build .", None),
        ("sandbox", "docker run alpine", ON),  # does not build
        ("k3s-ro", "kubectl get po", ON),
    ],
)
def test_no_sidecar_unless_set_up_and_the_command_builds(mode: str, command: str, sidecar: BuildSidecar | None) -> None:
    pod = _pod(build_lab_job(TEMPLATE, mode=mode, command=command, build_sidecar=sidecar, **KW))  # type: ignore[arg-type]
    assert "initContainers" not in pod
    assert "BUILDKIT_HOST" not in {e["name"] for e in pod["containers"][0]["env"]}


@pytest.mark.parametrize(
    ("argv", "want"),
    [
        (["build", "-t", "app:1", "."], ["--local", "context=.", "--local", "dockerfile=."]),
        (["buildx", "build", "--platform=linux/arm64", "--build-arg", "V=1", "ctx"], ["--local", "context=ctx", "--local", "dockerfile=ctx", "--opt", "platform=linux/arm64", "--opt", "build-arg:V=1"]),
        (["build", "-f", "docker/Dockerfile.prod", "--target", "run", "."], ["--local", "context=.", "--local", "dockerfile=docker", "--opt", "filename=Dockerfile.prod", "--opt", "target=run"]),
        (["image", "build", "--no-cache", "--load", "."], ["--local", "context=.", "--local", "dockerfile=.", "--no-cache"]),
    ],
)
def test_the_shim_turns_docker_build_into_buildctl(argv: list[str], want: list[str]) -> None:
    out = docker_to_buildctl(argv)
    assert isinstance(out, list)
    assert out[:4] == ["buildctl", "build", "--frontend", "dockerfile.v0"] and out[4:] == want


@pytest.mark.parametrize(
    ("argv", "says"),
    [
        (["run", "alpine"], "no container runtime"),
        (["compose", "up"], "no container runtime"),
        ([], "no container runtime"),
        (["build"], "needs a context"),
        (["build", "--squash", "."], "not supported"),
        (["build", "-f"], "-f needs a value"),
    ],
)
def test_the_shim_says_what_it_cannot_do(argv: list[str], says: str) -> None:
    out = docker_to_buildctl(argv)
    assert isinstance(out, str) and says in out


def test_the_settings_are_off_by_default_with_the_ghcr_image() -> None:
    from app.config import load_settings
    from app.execution.lab_build import LAB_BUILD_IMAGE

    d = load_settings({})
    assert (d.lab_build_image, d.lab_build_memory_limit, d.lab_build_state_size, d.lab_build_cpu_limit) == (LAB_BUILD_IMAGE, "", "", "")
    assert not BuildSidecar(d.lab_build_image, d.lab_build_memory_limit, d.lab_build_state_size, d.lab_build_cpu_limit).enabled  # owner's switch
    s = load_settings({"SEO_LAB_BUILD_IMAGE": IMAGE, "SEO_LAB_BUILD_MEMORY_LIMIT": "1Gi", "SEO_LAB_BUILD_STATE_SIZE": "2Gi", "SEO_LAB_BUILD_CPU_LIMIT": "1"})
    assert BuildSidecar(s.lab_build_image, s.lab_build_memory_limit, s.lab_build_state_size, s.lab_build_cpu_limit).enabled


def test_the_default_buildkit_image_is_the_ghcr_copy_of_a_mirrored_source() -> None:
    """D-251: lab images only from GHCR. The default is the copy workflow mirror-lab-emulators.yml makes, same digest."""
    from pathlib import Path

    from app.execution.lab_build import LAB_BUILD_IMAGE

    root = Path(__file__).resolve().parents[2]
    mirror = {}
    for line in (root / ".github" / "lab-emulator-images.txt").read_text(encoding="utf-8").splitlines():
        if line.strip() and not line.startswith("#"):
            tag, src = line.split()[:2]
            mirror[tag] = src
    ref, digest = LAB_BUILD_IMAGE.split("@")
    repo, tag = ref.rsplit(":", 1)
    assert repo == "ghcr.io/mrjithendar/lab-emulators" and tag in mirror
    assert mirror[tag].endswith("@" + digest) and "buildkit" in mirror[tag] and "rootless" in mirror[tag]


def test_with_a_tool_cache_buildkit_pulls_base_images_through_its_registry_mirror() -> None:
    url = "http://lab-tool-cache.jithendar.svc.cluster.local:8080"
    pod = _pod(build_lab_job(TEMPLATE, mode="sandbox", command="docker build -t x .", build_sidecar=ON, tool_cache_url=url, **KW))
    copy, bk = pod["initContainers"][0], pod["initContainers"][1]
    toml = {e["name"]: e["value"] for e in copy["env"]}["BUILDKITD_TOML"]
    host = "lab-tool-cache.jithendar.svc.cluster.local:8080"
    for reg in ("docker.io", "ghcr.io", "quay.io", "gcr.io", "registry.k8s.io"):
        assert f'[registry."{reg}"]\n  mirrors = ["{host}"]' in toml
    assert f'[registry."{host}"]\n  http = true' in toml
    assert copy["command"][:2] == ["sh", "-c"] and "buildkitd.toml" in copy["command"][2]
    assert bk["args"][-2:] == ["--config", "/lab-build/bin/buildkitd.toml"]
    assert {"name": "build-bin", "mountPath": "/lab-build/bin", "readOnly": True} in bk["volumeMounts"]


def test_without_a_tool_cache_buildkit_has_no_mirror_config() -> None:
    pod = _pod(build_lab_job(TEMPLATE, mode="sandbox", command="docker build -t x .", build_sidecar=ON, **KW))
    copy, bk = pod["initContainers"][0], pod["initContainers"][1]
    assert copy["command"][0] == "cp" and "env" not in copy
    assert "--config" not in bk["args"]


def test_a_dockerfile_from_stdin_is_supported() -> None:
    # 2026-12-14 BuildKit draft: `docker buildx build … -f- . <<'EOF'` failed with "option -f- is not supported".
    from app.execution.lab_build import STDIN_DIR

    for argv in (
        ["buildx", "build", "--platform", "linux/amd64,linux/arm64", "--progress=plain", "-t", "demo-app:test", "-f-", "."],
        ["build", "-f", "-", "."],
        ["build", "--file=-", "."],
    ):
        out = docker_to_buildctl(argv)
        assert isinstance(out, list), out
        assert "context=." in out and f"dockerfile={STDIN_DIR}" in out and not any(w.startswith("filename=") for w in out)
    out = docker_to_buildctl(["build", "-"])  # stdin is the Dockerfile, no context
    assert isinstance(out, list) and f"context={STDIN_DIR}" in out and f"dockerfile={STDIN_DIR}" in out
    out = docker_to_buildctl(["build", "-tdemo:test", "-fdocker/App.dockerfile", "."])
    assert isinstance(out, list) and "dockerfile=docker" in out and "filename=App.dockerfile" in out


def test_the_shim_writes_a_stdin_dockerfile_to_a_folder(monkeypatch: Any, tmp_path: Any) -> None:
    import io
    import os

    from app.execution import lab_build

    ran: list[list[str]] = []
    monkeypatch.setenv("BUILDKIT_HOST", "tcp://127.0.0.1:1234")
    monkeypatch.setenv("TMPDIR", str(tmp_path))
    monkeypatch.setattr("sys.stdin", io.StringIO("FROM debian:bookworm-slim\n"))
    monkeypatch.setattr(os, "execvp", lambda exe, argv: ran.append(argv))
    assert lab_build.main(["buildx", "build", "-f-", "."]) == 0
    folder = next(w.split("=", 1)[1] for w in ran[0] if w.startswith("dockerfile="))
    assert folder.startswith(str(tmp_path)) and open(os.path.join(folder, "Dockerfile")).read() == "FROM debian:bookworm-slim\n"
