"""The lab's qemu failover layer (D-264, KAN-110): the other CPU type's build of the lab image on a node of this one.

The k8s-deployments DaemonSet `binfmt` registers qemu's arm64 handlers on every node (binfmt_misc, fix-binary flag),
so an amd64 node runs an arm64 image, more slowly. The lab image is multi-arch; this module finds the digest of one
CPU type's build in its image index, so the lab Job can name that build (a single-arch manifest) instead of the tag.
"""

from __future__ import annotations

import asyncio
import json
import re
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Awaitable, Callable
from typing import Any

_INDEX_TYPES = ", ".join(
    (
        "application/vnd.oci.image.index.v1+json",
        "application/vnd.docker.distribution.manifest.list.v2+json",
        "application/vnd.oci.image.manifest.v1+json",
        "application/vnd.docker.distribution.manifest.v2+json",
    )
)

# fetch(url, headers) -> (status, response headers, body). Replaced in tests.
Fetch = Callable[[str, dict[str, str]], Awaitable[tuple[int, dict[str, str], bytes]]]


def other_arch(arch: str) -> str:
    return {"amd64": "arm64", "arm64": "amd64"}.get(arch, "")


def emulation_note(guest: str, host: str) -> str:
    """What the run report says about a run under qemu."""
    return f"ran under qemu emulation ({guest} on {host})"


def lab_image(template: dict[str, Any], build: str, container: str = "lab") -> str:
    """The lab container's image in a Job template, as build_lab_job fills it in."""
    for c in template.get("spec", {}).get("template", {}).get("spec", {}).get("containers") or []:
        if c.get("name") == container and c.get("image"):
            return str(c["image"]).replace("{build}", build)
    return ""


def split_ref(ref: str) -> tuple[str, str, str, str]:
    """image reference → (reference without tag or digest, registry host, repository path, tag or digest)."""
    name, _, at = ref.partition("@")
    last = name.rsplit("/", 1)[-1]
    tag = ""
    if ":" in last:
        name, tag = name.rsplit(":", 1)
    first = name.split("/", 1)[0]
    if "/" in name and ("." in first or ":" in first or first == "localhost"):
        host, path = first, name.split("/", 1)[1]
    else:
        host, path = "docker.io", name if "/" in name else f"library/{name}"
    return name, host, path, at or tag or "latest"


async def _fetch(url: str, headers: dict[str, str]) -> tuple[int, dict[str, str], bytes]:
    def get() -> tuple[int, dict[str, str], bytes]:
        req = urllib.request.Request(url, headers=headers)  # noqa: S310 - a registry URL built from the lab image
        try:
            with urllib.request.urlopen(req, timeout=10) as r:  # noqa: S310
                return int(r.status), {k.lower(): v for k, v in r.headers.items()}, r.read(1_000_000)
        except urllib.error.HTTPError as e:
            return int(e.code), {k.lower(): v for k, v in (e.headers or {}).items()}, b""

    return await asyncio.to_thread(get)


async def arch_image(ref: str, arch: str, fetch: Fetch | None = None) -> str:
    """`ref`'s build for linux/`arch`: "<repository>@sha256:…" (the platform's manifest in the image index). Anonymous
    pull only (the lab image is public on GHCR). Raises ValueError with the reason when there is none."""
    fetch = fetch or _fetch
    name, host, path, ver = split_ref(ref)
    api = "registry-1.docker.io" if host == "docker.io" else host
    url = f"https://{api}/v2/{path}/manifests/{ver}"
    headers = {"Accept": _INDEX_TYPES}
    status, h, body = await fetch(url, headers)
    if status == 401:
        challenge = h.get("www-authenticate", "")
        params = dict(re.findall(r'(\w+)="([^"]*)"', challenge))
        if not challenge.lower().startswith("bearer") or "realm" not in params:
            raise ValueError(f"{host} asks for a login the lab does not have")
        query = urllib.parse.urlencode({k: v for k, v in params.items() if k in ("service", "scope")} or {"scope": f"repository:{path}:pull"})
        ts, _, tb = await fetch(f"{params['realm']}?{query}", {})
        token = (json.loads(tb or b"{}") if ts == 200 else {}).get("token") or ""
        if not token:
            raise ValueError(f"no pull token from {host} (HTTP {ts})")
        status, h, body = await fetch(url, {**headers, "Authorization": f"Bearer {token}"})
    if status != 200:
        raise ValueError(f"{host} answered HTTP {status} for {path}:{ver}")
    doc = json.loads(body or b"{}")
    for m in doc.get("manifests") or []:
        p = m.get("platform") or {}
        if p.get("os") == "linux" and p.get("architecture") == arch and str(m.get("digest", "")).startswith("sha256:"):
            return f"{name}@{m['digest']}"
    raise ValueError(f"{path}:{ver} has no linux/{arch} build" if doc.get("manifests") else f"{path}:{ver} is not a multi-arch image")
