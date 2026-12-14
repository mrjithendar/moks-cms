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
- The pod stays offline (the sandbox NetworkPolicy covers the sidecar too): builds from `scratch` or a local context
  work; a `FROM <registry image>` fails until base images come from a mirror in the cache.

Not covered: `kind`, `sam local` and `docker run` need a container runtime, not a builder; they stay "can't verify in
the lab".
"""

from __future__ import annotations

import posixpath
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

_BUILDERS = {"docker", "podman", "buildctl"}
_VALUE_OPTS = {"-f", "--file", "--build-arg", "--target", "--platform", "-t", "--tag", "--label", "--cache-from", "--cache-to", "--output", "-o", "--progress", "--network", "--secret", "--ssh"}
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


def add_build_sidecar(pod_spec: dict[str, Any], sidecar: BuildSidecar) -> None:
    """Add BuildKit to one sandbox lab pod (see the module docstring)."""
    limits = {"memory": sidecar.memory_limit, **({"cpu": sidecar.cpu_limit} if sidecar.cpu_limit else {})}
    inits = pod_spec.setdefault("initContainers", [])
    inits.append(
        {
            "name": "buildctl-copy",
            "image": sidecar.image,
            "command": ["cp", "/usr/bin/buildctl", f"{BUILD_BIN}/buildctl"],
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
            "args": ["--addr", BUILDKIT_ADDR, "--oci-worker-no-process-sandbox"],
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
            "volumeMounts": [{"name": "build-state", "mountPath": "/home/user/.local/share/buildkit"}],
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
        return f"`{sub}`: the lab has no container runtime, only an image builder (docker build); this can't be verified in the lab"
    context, dockerfile, opts = "", "", []
    i = 0
    while i < len(args):
        a = args[i]
        key, eq, inline = a.partition("=") if a.startswith("--") else (a, "", "")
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
        elif a.startswith("-"):
            return f"docker build option {key} is not supported in the lab"
        else:
            context = a
        i += 1
    if not context:
        return "docker build needs a context (for example `.`)"
    df_dir, df_name = (posixpath.dirname(dockerfile) or ".", posixpath.basename(dockerfile)) if dockerfile else (context, "Dockerfile")
    cmd = ["buildctl", "build", "--frontend", "dockerfile.v0", "--local", f"context={context}", "--local", f"dockerfile={df_dir}"]
    if df_name != "Dockerfile":
        cmd += ["--opt", f"filename={df_name}"]
    return cmd + opts


def main(argv: list[str] | None = None) -> int:
    """The shim: `docker`/`podman` on PATH in a lab run with the build sidecar."""
    import os
    import sys

    argv = sys.argv[1:] if argv is None else argv
    out = docker_to_buildctl(argv)
    if isinstance(out, str):
        print(out, file=sys.stderr)
        return 125
    os.execvp(out[0], out)  # noqa: S606 - buildctl from the pod's init container, args from the command line
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
