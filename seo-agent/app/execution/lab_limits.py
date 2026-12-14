"""What the lab cannot verify, and versions the article names (D-230, KAN-95).

Standard library only. Group C of the lab plan: a command that needs a container daemon, cloud credentials, a live
cluster, remote hosts or systemd cannot be verified in the lab, whose pod has none of them and no internet access. It
is not run and becomes a warning, "can't verify in the lab", instead of failing the draft with an error that says
nothing about the article. Version checks: a draft that names `terraform 1.9` while the lab ran terraform 1.17.3 gets
a warning, because the output the article shows may differ.
"""

from __future__ import annotations

import re
import shlex

from .lab_tools import _ASSIGN_RE, _PREFIX_WORDS, _SPLIT_RE

# Arguments that only print the tool's own version or help: never need anything outside the lab.
_LOCAL_ONLY = frozenset({"version", "--version", "-v", "-V", "-version", "help", "--help", "-help", "-h", "completion"})

DAEMON = "a container daemon (Docker or Podman)"
CLOUD = "cloud credentials and internet access"
CLUSTER = "a live Kubernetes cluster"
HOSTS = "remote hosts"
PROVIDERS = "provider downloads and cloud credentials"
SYSTEMD = "systemd"

# Container tools: any subcommand that talks to the daemon.
_CONTAINER = frozenset({"docker", "podman", "nerdctl", "buildah", "docker-compose"})
# Cloud provider CLIs (lab plan Group E): any call except version/help.
_CLOUD = frozenset({
    "aws", "sam", "cdk", "eksctl", "copilot", "gcloud", "gsutil", "bq", "az", "azd", "func", "oci", "ibmcloud", "aliyun",
    "doctl", "hcloud", "linode-cli", "vultr-cli", "scw", "ovhcloud", "cntb", "wrangler", "vercel", "netlify", "flyctl",
    "fly", "railway", "heroku", "supabase", "neonctl", "pscale", "atlas", "s5cmd", "steampipe", "cloudquery",
})
# terraform/tofu subcommands that download providers or call the cloud.
_IAC_REMOTE = frozenset({"init", "plan", "apply", "destroy", "import", "refresh", "output", "state", "taint", "untaint", "console", "providers", "get", "login", "workspace"})
# Kubernetes CLIs: the subcommands that work without a cluster; everything else needs one.
_K8S_OFFLINE = {
    "kubectl": frozenset({"kustomize", "completion", "config", "plugin"}),
    "helm": frozenset({"template", "lint", "create", "package", "show", "inspect", "env", "plugin", "dependency", "dep", "verify"}),
    "kustomize": frozenset({"build", "create", "edit", "cfg", "fn", "localize"}),
    "k9s": frozenset({"info"}),
    "argocd": frozenset(),
    "flux": frozenset({"build", "envsubst"}),
    "istioctl": frozenset({"manifest", "profile", "validate"}),
    "velero": frozenset(),
    "stern": frozenset(),
    "kubectx": frozenset(),
    "kubens": frozenset(),
    "cilium": frozenset(),
    "crictl": frozenset(),
    "kind": frozenset({"build"}),
}
_ANSIBLE = frozenset({"ansible", "ansible-playbook", "ansible-pull", "salt-ssh"})
_SYSTEMD = frozenset({"systemctl", "journalctl", "hostnamectl", "timedatectl", "loginctl"})


def _segments(command: str) -> list[list[str]]:
    """Each simple command of a shell line as its words, without leading assignments and prefixes like sudo."""
    out: list[list[str]] = []
    for part in _SPLIT_RE.split(command or ""):
        try:
            words = shlex.split(part, comments=True)
        except ValueError:
            words = part.split()
        while words and (_ASSIGN_RE.match(words[0]) or words[0] in _PREFIX_WORDS):
            words = words[1:]
        if words:
            words[0] = words[0].rsplit("/", 1)[-1]
            out.append(words)
    return out


def _sub(words: list[str]) -> str:
    """The first argument that is not an option: the subcommand."""
    return next((w for w in words[1:] if not w.startswith("-")), "")


def _local_only(words: list[str]) -> bool:
    return any(w in _LOCAL_ONLY for w in words[1:2]) or _sub(words) in _LOCAL_ONLY or any(w in ("--version", "--help", "-help", "-h") for w in words[1:])


def _builds_image(words: list[str]) -> bool:
    """`docker build`, `docker buildx build`, `docker image build`, `podman build`: what the BuildKit sidecar runs."""
    if words[0] not in ("docker", "podman"):
        return False
    args = [w for w in words[1:] if not w.startswith("-")][:2]
    return args[:1] == ["build"] or args[:2] in (["buildx", "build"], ["image", "build"])


def _shim_probe(words: list[str]) -> bool:
    """`docker buildx version`: the lab's docker shim answers it (D-279), like `docker version`."""
    return words[0] in ("docker", "podman") and words[1:3] in (["buildx", "version"], ["buildx", "--version"])


def needs_outside(command: str, mode: str = "sandbox", can_build: bool = False, has_cluster: bool = False) -> str | None:
    """What a command needs that the lab does not have, in words, or None when the lab can try it. `k3s-ro` mode has a
    read-only cluster, so Kubernetes reads are left to the lab's own safety rules there. `can_build`: the BuildKit
    sidecar is set up (D-239), so an image build is tried in a sandbox run instead of "can't verify" (D-279).
    `has_cluster`: the sandbox run gets a throwaway cluster of its own (vCluster, D-302), so kubectl and helm are tried."""
    for words in _segments(command):
        name = words[0]
        if _local_only(words) or _shim_probe(words):
            continue
        sub = _sub(words)
        if name in _CONTAINER:
            if can_build and mode == "sandbox" and _builds_image(words):
                continue
            return DAEMON
        if name in _CLOUD:
            if any(w.startswith("--endpoint-url") for w in words) or "AWS_ENDPOINT_URL" in command:
                continue  # pointed at an emulator or another endpoint the run provides (lab plan step 5)
            return CLOUD
        if name in ("terraform", "tofu", "terragrunt") and sub in _IAC_REMOTE | {"run-all", "run"}:
            return PROVIDERS
        if name in _ANSIBLE:
            if name == "ansible" and "localhost" in words[1:3]:
                continue
            if any(w in ("--syntax-check", "--list-tasks", "--list-hosts") for w in words):
                continue
            return HOSTS
        if name in _SYSTEMD:
            return SYSTEMD
        if name in _K8S_OFFLINE and mode != "k3s-ro" and not (has_cluster and mode == "sandbox"):
            if name == "kubectl" and ("--dry-run=client" in words or "--client" in words):
                continue
            if sub not in _K8S_OFFLINE[name]:
                return CLUSTER
    return None


_VERSION_RE = r"(?<![\w.-]){name}(?:\s+(?:CLI|version|v(?=\d)))?\s+v?(\d+\.\d+(?:\.\d+)?)\b"


def named_versions(text: str, tool: str) -> list[str]:
    """The versions of `tool` the article names in prose or headings ("Terraform 1.9", "helm v3.14.0"), in order."""
    seen: dict[str, None] = {}
    for m in re.finditer(_VERSION_RE.format(name=re.escape(tool)), text or "", re.IGNORECASE):
        seen[m.group(1)] = None
    return list(seen)


def version_differs(named: str, ran: str) -> bool:
    """True when the version the article names is not the one the lab ran, compared on as many parts as the article
    gives: "1.9" matches 1.9.4, "1.9" does not match 1.17.3."""
    a = named.lstrip("v").split(".")
    b = ran.lstrip("v").split(".")
    return a != b[: len(a)]
