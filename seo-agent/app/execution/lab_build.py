"""The lab's container-build sidecar (D-239, KAN-100): rootless BuildKit next to the lab command, so `docker build`,
`docker buildx build`, `podman build` and `buildctl build` lines in a draft can run in a sandbox lab run.

Off unless the owner fills every setting it needs (SEO_LAB_BUILD_MEMORY_LIMIT, SEO_LAB_BUILD_STATE_SIZE; the image
defaults to LAB_BUILD_IMAGE, the GHCR copy; SEO_LAB_BUILD_CPU_LIMIT is optional), and added only to a sandbox run whose command builds
an image. Shape, tested on the cluster on 2026-12-13:

- `buildctl-copy` (init container): copies `buildctl` out of the same digest-pinned BuildKit image into the pod, so the
  lab image carries no unchecked download.
- `buildkitd` (native sidecar, restartPolicy Always): rootless BuildKit as uid 1000, `--oci-worker-no-process-sandbox`,
  listening on 127.0.0.1:1234 (reachable only inside the pod; a unix socket cannot be handed to the lab's uid from
  rootlesskit's user namespace). The startup probe holds the lab command back until BuildKit answers.
- Never privileged. Rootless BuildKit does need seccomp and AppArmor `Unconfined` on its own container: with the
  default seccomp profile rootlesskit cannot create its user namespace ("fork/exec /proc/self/exe: operation not
  permitted"). Non-root (uid 1000), all capabilities dropped but SETUID/SETGID, which rootlesskit's newuidmap needs
  together with privilege escalation (without either: "newuidmap: Could not set caps" / "operation not permitted";
  tested 2026-12-14, D-262). The lab container keeps RuntimeDefault, no capabilities and a read-only root.
- The pod stays offline (the sandbox NetworkPolicy covers the sidecar too). Base images come from the tool cache's
  registry mirror (D-267, app/tool_mirrors_registry.py): when the run has a tool cache, the init container also writes
  a buildkitd.toml naming the cache as the plain-HTTP mirror of docker.io, ghcr.io, quay.io, gcr.io and
  registry.k8s.io, and BuildKit starts with `--config` on it. A `FROM` from another registry still fails.
- Snapshotter overlayfs, named outright (D-271). The pod's fsGroup makes the state emptyDir setgid with a group that
  rootlesskit's user namespace does not map, and the kernel refuses an overlay mount on such directories ("permission
  denied"); BuildKit's auto choice then fell back to `native`, which copies every layer (python:3.12-slim 66 s,
  node:22-slim 119 s, past the 50 s command limit). So the container first makes its own state directory inside the
  volume with its own group and no setgid, and runs BuildKit there with `--oci-worker-snapshotter=overlayfs`: same
  builds 7 s and 10 s. Named, not auto, so a broken overlay stops the sidecar instead of quietly going slow.

Not covered: `kind`, `sam local` and `docker run` need a container runtime, not a builder; they stay "can't verify in
the lab".

D-279 (KAN-119): the docker/podman shim is on PATH in every sandbox run, not only in runs with the sidecar, so a
writer's probe (`docker version`, `docker buildx version`) gets a truthful answer instead of 127 "command not found".
A probe does not attach the sidecar (it needs no builder, and starting BuildKit for it costs a pod's worth of memory);
a line that probes and builds (`docker buildx version && docker buildx build …`) gets it because it builds.
"""

from __future__ import annotations

import posixpath
import urllib.parse
from dataclasses import dataclass
from typing import Any

from app.execution.lab_tools import commands_in

# The image the owner's switch uses unless SEO_LAB_BUILD_IMAGE names another: the GHCR copy of moby/buildkit:v0.35.2-rootless
# (the version tested on the cluster, D-239), copied by digest by workflow mirror-lab-emulators.yml (D-251: lab images
# only from GHCR). Setting it alone does not switch the sidecar on.
LAB_BUILD_IMAGE = "ghcr.io/mrjithendar/lab-emulators:buildkit-v0.35.2-rootless@sha256:0d706fe3ed5604c894881c3c2b15a15f786f90520c3e40d3954b93c03db52585"
BUILDKIT_ADDR = "tcp://127.0.0.1:1234"
BUILD_BIN = "/lab-build/bin"  # buildctl, copied in by the init container
SHIM_BIN = "/opt/lab-build/bin"  # docker/podman shims from the lab image (seo-agent/lab/docker-build)
LAB_CONTAINER = "lab"

MIRRORED_REGISTRIES = ("docker.io", "ghcr.io", "quay.io", "gcr.io", "registry.k8s.io")  # app/tool_mirrors_registry.py
CONFIG_FILE = f"{BUILD_BIN}/buildkitd.toml"
STATE_MOUNT = "/home/user/.local/share/buildkit"  # the build-state emptyDir
STATE_ROOT = f"{STATE_MOUNT}/state"  # BuildKit's --root: made by uid 1000 with its own group, no setgid (D-271)
# The image's entrypoint is `rootlesskit buildkitd`; this runs it the same way after preparing STATE_ROOT. $0 is the
# directory, "$@" the buildkitd flags.
_BUILDKITD_CMD = 'mkdir -p "$0" && chgrp "$(id -g)" "$0" && chmod g-s "$0" && exec rootlesskit buildkitd --root "$0" "$@"'

_BUILDERS = {"docker", "podman", "buildctl"}
_VALUE_OPTS = {"-f", "--file", "--build-arg", "--target", "--platform", "-t", "--tag", "--label", "--cache-from", "--cache-to", "--output", "-o", "--progress", "--network", "--secret", "--ssh"}
_SHORT_VALUE_OPTS = {"-f", "-t", "-o"}
STDIN_DIR = "<stdin>"  # stands for the folder main() writes a Dockerfile read from stdin into
_FLAG_OPTS = {"--pull", "--load", "--push", "-q", "--quiet", "--rm", "--force-rm"}


@dataclass(frozen=True)
class BuildSidecar:
    image: str = ""  # BuildKit rootless image, pinned by digest
    memory_limit: str = ""
    state_size: str = ""  # emptyDir sizeLimit for BuildKit's state (layers, cache)
    cpu_limit: str = ""

    @property
    def enabled(self) -> bool:
        return bool(self.image and self.memory_limit and self.state_size)


def needs_build(command: str) -> bool:
    """Does this command build a container image? `docker build`, `docker buildx build`, `docker image build`,
    `podman build`, `buildctl build`."""
    if not _BUILDERS & set(commands_in(command)):
        return False
    words = command.replace(";", " ").replace("&&", " ").replace("|", " ").split()
    return any(w in _BUILDERS and "build" in words[i + 1 : i + 4] for i, w in enumerate(words))


def buildkitd_toml(tool_cache_url: str) -> str:
    """BuildKit's registry settings: the tool cache (host:port of its URL) as the plain-HTTP mirror of each mirrored
    registry. Empty when there is no tool cache."""
    host = urllib.parse.urlsplit(tool_cache_url).netloc if tool_cache_url else ""
    if not host:
        return ""
    lines = [f'[registry."{r}"]\n  mirrors = ["{host}"]\n' for r in MIRRORED_REGISTRIES]
    lines.append(f'[registry."{host}"]\n  http = true\n')
    return "\n".join(lines)


def add_build_sidecar(pod_spec: dict[str, Any], sidecar: BuildSidecar, tool_cache_url: str = "") -> None:
    """Add BuildKit to one sandbox lab pod (see the module docstring)."""
    limits = {"memory": sidecar.memory_limit, **({"cpu": sidecar.cpu_limit} if sidecar.cpu_limit else {})}
    inits = pod_spec.setdefault("initContainers", [])
    toml = buildkitd_toml(tool_cache_url)
    copy: dict[str, Any] = {"command": ["cp", "/usr/bin/buildctl", f"{BUILD_BIN}/buildctl"]}
    if toml:  # the BuildKit image's own shell writes the config next to buildctl (D-267)
        copy = {
            "command": ["sh", "-c", 'cp /usr/bin/buildctl "$0/buildctl" && printf "%s" "$BUILDKITD_TOML" > "$0/buildkitd.toml"', BUILD_BIN],
            "env": [{"name": "BUILDKITD_TOML", "value": toml}],
        }
    inits.append(
        {
            "name": "buildctl-copy",
            "image": sidecar.image,
            **copy,
            "resources": {"limits": {"memory": "64Mi"}},
            "securityContext": {"allowPrivilegeEscalation": False, "readOnlyRootFilesystem": True, "capabilities": {"drop": ["ALL"]}},
            "volumeMounts": [{"name": "build-bin", "mountPath": BUILD_BIN}],
        }
    )
    inits.append(
        {
            "name": "buildkitd",
            "image": sidecar.image,
            "restartPolicy": "Always",
            "command": ["sh", "-c", _BUILDKITD_CMD, STATE_ROOT],
            "args": [
                "--addr",
                BUILDKIT_ADDR,
                "--oci-worker-no-process-sandbox",
                "--oci-worker-snapshotter=overlayfs",
                *(["--config", CONFIG_FILE] if toml else []),
            ],
            # Tested on the cluster 2026-12-14 (KAN-100): rootlesskit's newuidmap needs its file capabilities, so
            # privilege escalation stays allowed and SETUID/SETGID stay in the bounding set; a read-only root breaks
            # rootlesskit's state directory. Everything else is dropped.
            "securityContext": {
                "runAsNonRoot": True,
                "runAsUser": 1000,
                "runAsGroup": 1000,
                "privileged": False,
                "allowPrivilegeEscalation": True,
                "capabilities": {"drop": ["ALL"], "add": ["SETUID", "SETGID"]},
                "seccompProfile": {"type": "Unconfined"},
                "appArmorProfile": {"type": "Unconfined"},
            },
            "startupProbe": {"exec": {"command": ["buildctl", "--addr", BUILDKIT_ADDR, "debug", "workers"]}, "periodSeconds": 1, "failureThreshold": 60},
            "resources": {"limits": limits},
            "volumeMounts": [
                {"name": "build-state", "mountPath": STATE_MOUNT},
                *([{"name": "build-bin", "mountPath": BUILD_BIN, "readOnly": True}] if toml else []),
            ],
        }
    )
    volumes = pod_spec.setdefault("volumes", [])
    volumes.append({"name": "build-bin", "emptyDir": {"sizeLimit": "128Mi"}})
    volumes.append({"name": "build-state", "emptyDir": {"sizeLimit": sidecar.state_size}})
    for c in pod_spec.get("containers") or []:
        if c.get("name") != LAB_CONTAINER:
            continue
        c.setdefault("volumeMounts", []).append({"name": "build-bin", "mountPath": BUILD_BIN, "readOnly": True})
        env = [e for e in (c.get("env") or []) if e.get("name") not in ("BUILDKIT_HOST", "LAB_BUILD_PATH")]
        env += [{"name": "BUILDKIT_HOST", "value": BUILDKIT_ADDR}, {"name": "LAB_BUILD_PATH", "value": f"{SHIM_BIN}:{BUILD_BIN}"}]
        c["env"] = env


# --- The docker/podman shim in the lab image ---------------------------------------------------------------------


def docker_to_buildctl(argv: list[str]) -> list[str] | str:
    """`docker build …` (or buildx build, image build, podman build) as a `buildctl build` command line, or the reason
    it cannot run in the lab. The image is built and kept in BuildKit's cache; nothing is pushed or loaded."""
    args = list(argv)
    if args[:2] in (["buildx", "build"], ["image", "build"]):
        args = args[2:]
    elif args[:1] == ["build"]:
        args = args[1:]
    else:
        sub = " ".join(args[:2]) or "(nothing)"
        return f"`docker {sub}` is not available in the lab: it has no container runtime, only an image builder (docker build, docker buildx build); this can't be verified in the lab"
    context, dockerfile, opts = "", "", []
    i = 0
    while i < len(args):
        a = args[i]
        key, eq, inline = a.partition("=") if a.startswith("--") else (a, "", "")
        if not a.startswith("--") and len(a) > 2 and a[:2] in _SHORT_VALUE_OPTS:
            key, eq, inline = a[:2], "=", a[2:]  # -f- , -tdemo:test: a short option with its value attached
        if key in _VALUE_OPTS:
            if eq:
                val = inline
            elif i + 1 < len(args):
                i += 1
                val = args[i]
            else:
                return f"{key} needs a value"
            if key in ("-f", "--file"):
                dockerfile = val
            elif key == "--build-arg":
                opts += ["--opt", f"build-arg:{val}"]
            elif key == "--target":
                opts += ["--opt", f"target={val}"]
            elif key == "--platform":
                opts += ["--opt", f"platform={val}"]
            # the rest (-t, --label, --output…) are accepted and not needed: nothing is pushed or loaded
        elif key == "--no-cache":
            opts += ["--no-cache"]
        elif key in _FLAG_OPTS:
            pass
        elif a.startswith("-") and a != "-":
            return f"docker build option {key} is not supported in the lab"
        else:
            context = a
        i += 1
    if not context:
        return "docker build needs a context (for example `.`)"
    if context == "-":
        # `docker build - < Dockerfile`: stdin is the Dockerfile and there is no context.
        context, dockerfile = STDIN_DIR, "-"
    if dockerfile == "-":
        # `-f-` / `-f -` / `--file=-`: the Dockerfile comes from stdin (often a heredoc); main() writes it to STDIN_DIR.
        df_dir, df_name = STDIN_DIR, "Dockerfile"
    else:
        df_dir, df_name = (posixpath.dirname(dockerfile) or ".", posixpath.basename(dockerfile)) if dockerfile else (context, "Dockerfile")
    cmd = ["buildctl", "build", "--frontend", "dockerfile.v0", "--local", f"context={context}", "--local", f"dockerfile={df_dir}"]
    if df_name != "Dockerfile":
        cmd += ["--opt", f"filename={df_name}"]
    return cmd + opts


SHIM_VERSION = "lab-shim"  # what `docker version` answers: no Docker release is installed, only this stand-in


def is_probe(argv: list[str]) -> bool:
    """`docker version`, `docker --version`, `docker -v`, `docker buildx version`, `docker buildx --version`: a probe the
    shim answers itself, without BuildKit (D-279)."""
    a = [w for w in argv if w]
    return a[:1] in (["version"], ["--version"], ["-v"]) or a[:2] in (["buildx", "version"], ["buildx", "--version"])


def _buildctl_version() -> str:
    import shutil
    import subprocess

    exe = shutil.which("buildctl")
    if not exe:
        return ""
    try:
        out = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=5, check=False)  # noqa: S603 - fixed argv
    except (OSError, subprocess.SubprocessError):
        return ""
    return (out.stdout or "").strip()


def probe_answer(argv: list[str], buildkit_host: str, buildctl_version: str = "") -> str:
    """The shim's truthful answer to a probe (D-279, KAN-119): it is a BuildKit-backed stand-in, not Docker, and says
    whether this run has the BuildKit sidecar. A probe never attaches the sidecar: only a command that builds does."""
    a = [w for w in argv if w]
    builder = (
        f"BuildKit sidecar attached at {buildkit_host}" + (f" ({buildctl_version})" if buildctl_version else "")
        if buildkit_host
        else "BuildKit sidecar not attached to this run: it is added when the command line builds (docker build, docker buildx build, buildctl build)"
    )
    if a[:1] == ["buildx"]:
        return f"github.com/docker/buildx {SHIM_VERSION} (lab shim: `docker buildx build` runs as `buildctl build` on rootless BuildKit; {builder})"
    if a[:1] in (["--version"], ["-v"]):
        return f"Docker version {SHIM_VERSION} (lab shim backed by BuildKit, no Docker daemon)"
    return "\n".join(
        (
            "Client: lab docker shim (not Docker)",
            f" Version:  {SHIM_VERSION}",
            " Builds:   docker build / docker buildx build (with --platform) run as buildctl build on rootless BuildKit",
            " Missing:  docker run, compose, push, pull and every other subcommand (the lab has no container runtime)",
            f" Builder:  {builder}",
            "Server: none (no Docker daemon)",
        )
    )


def main(argv: list[str] | None = None) -> int:
    """The shim: `docker`/`podman` on PATH in every sandbox lab run (D-279; before it, only in runs with the sidecar).
    Probes answer truthfully, builds go to the BuildKit sidecar, anything else exits non-zero and says why."""
    import os
    import sys

    argv = sys.argv[1:] if argv is None else argv
    if is_probe(argv):
        host = os.environ.get("BUILDKIT_HOST", "")
        print(probe_answer(argv, host, _buildctl_version() if host else ""))
        return 0
    out = docker_to_buildctl(argv)
    if isinstance(out, str):
        print(f"lab: {out}", file=sys.stderr)
        return 125
    if not os.environ.get("BUILDKIT_HOST"):
        print("lab: docker build needs the lab's BuildKit sidecar, which this run does not have (it is off, or the command was not seen as a build)", file=sys.stderr)
        return 125
    if any(STDIN_DIR in w for w in out):
        import tempfile

        folder = tempfile.mkdtemp(prefix="lab-dockerfile-", dir=os.environ.get("TMPDIR") or "/tmp")  # noqa: S108 - the pod's emptyDir
        with open(os.path.join(folder, "Dockerfile"), "w", encoding="utf-8") as fh:
            fh.write(sys.stdin.read())
        out = [w.replace(STDIN_DIR, folder) for w in out]
    ignored = [w for w in argv if w.split("=", 1)[0] in ("--load", "--push", "--output", "-o")]
    if ignored:
        print(f"lab: {', '.join(ignored)} ignored: the image is built and stays in BuildKit's cache; nothing is loaded or pushed", file=sys.stderr)
    os.execvp(out[0], out)  # noqa: S606 - buildctl from the pod's init container, args from the command line
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
