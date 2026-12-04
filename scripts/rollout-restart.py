#!/usr/bin/env python3
"""Restart every Deployment, StatefulSet and DaemonSet in a namespace, as the cluster lists them now, and wait for each.

  python3 scripts/rollout-restart.py --namespace jithendar --first ghcr.io/mrjithendar/moks-cms \
      [--timeout 5m] [--summary "$GITHUB_STEP_SUMMARY"]                                      (KUBECONFIG set)

Every workload of the site runs :latest with imagePullPolicy Always, so a restart is how a new image reaches its pods.
The list comes from the cluster, not from Git: what other repositories deploy into the namespace (the practice
executor) and whatever is added later are restarted too, with no list to keep up to date (owner, 2026-12-04).

Order: the workloads whose containers run an image named by --first restart first, and the rest only once those are
ready (or have timed out). For jithendar that is the web app (moks-cms): it applies the database migrations the SEO
agent needs when it starts. Init containers do not count.

Not restarted, with a warning: a paused Deployment (kubectl refuses), and a StatefulSet or DaemonSet whose update
strategy is OnDelete (a restart changes nothing until someone deletes its pods).

Exits 1 when the list cannot be read, a restart is refused, or a workload is not ready within --timeout (its pods are
printed). Prints GitHub Actions annotations. Standard library only: the same file runs in jithendar.com's deploy
(.github/workflows/deploy-kubernetes.yml) and in moks-cms's release (its copy of this file). KUBECTL overrides the
kubectl binary.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from dataclasses import dataclass, field
from typing import Callable

KINDS = {"Deployment": "deployment", "StatefulSet": "statefulset", "DaemonSet": "daemonset"}
RESOURCES = "deployments.apps,statefulsets.apps,daemonsets.apps"

Run = Callable[[list[str]], subprocess.CompletedProcess]
Say = Callable[[str], None]


def say_now(text: str) -> None:
    # Flushed line by line: in CI stdout is a pipe, and buffered output showed every restart at the time the step ended
    # (2026-12-04), which hid that the web app had restarted before the release it should have pulled was published.
    print(text, flush=True)


def kubectl(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run([os.environ.get("KUBECTL", "kubectl"), *args], capture_output=True, text=True, check=False)


def repository(image: str) -> str:
    """ghcr.io/x/y:tag, ghcr.io/x/y@sha256:... or registry:5000/x/y → the image's repository, without tag or digest."""
    name = image.split("@", 1)[0]
    return name[: name.rfind(":")] if name.rfind(":") > name.rfind("/") else name


@dataclass
class Workload:
    ref: str  # kind/name, as kubectl takes it
    images: list[str]
    selector: dict[str, str]
    skip: str = ""  # why it is not restarted


def workloads(items: list[dict]) -> list[Workload]:
    found = []
    for item in items:
        kind = KINDS.get(item.get("kind", ""))
        if not kind:
            continue
        spec = item.get("spec") or {}
        pod = (spec.get("template") or {}).get("spec") or {}
        w = Workload(
            ref=f"{kind}/{item['metadata']['name']}",
            images=[c.get("image", "") for c in pod.get("containers") or []],
            selector=(spec.get("selector") or {}).get("matchLabels") or {},
        )
        if kind == "deployment" and spec.get("paused"):
            w.skip = "it is paused (kubectl rollout resume it first)"
        elif kind != "deployment" and (spec.get("updateStrategy") or {}).get("type") == "OnDelete":
            w.skip = "its update strategy is OnDelete, so its pods change only when they are deleted"
        found.append(w)
    return sorted(found, key=lambda w: w.ref)


def waves(found: list[Workload], first: list[str]) -> list[list[Workload]]:
    """The workloads running a --first image, then the rest. Empty waves are left out."""
    wanted = {repository(f) for f in first}
    early = [w for w in found if any(repository(i) in wanted for i in w.images)]
    late = [w for w in found if w not in early]
    return [wave for wave in (early, late) if wave]


@dataclass
class Result:
    namespace: str
    listed: list[str] = field(default_factory=list)
    ready: list[str] = field(default_factory=list)
    failed: list[str] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)
    unreadable: str = ""

    @property
    def ok(self) -> bool:
        return not self.unreadable and not self.failed

    def markdown(self) -> str:
        lines = [f"### Restarted in namespace {self.namespace}", ""]
        if self.unreadable:
            lines.append(f"- Could not list the workloads: {self.unreadable}")
            return "\n".join(lines) + "\n"
        if not self.listed:
            lines.append("- No Deployment, StatefulSet or DaemonSet in the namespace: nothing restarted.")
        else:
            lines.append(f"- Listed from the cluster: {' '.join(self.listed)}")
        if self.ready:
            lines.append(f"- Restarted and ready: {' '.join(self.ready)}")
        if self.failed:
            lines.append(f"- **Not ready or not restarted:** {' '.join(self.failed)}")
        if self.skipped:
            lines.append(f"- Not restarted: {'; '.join(self.skipped)}")
        return "\n".join(lines) + "\n"


def restart_all(namespace: str, first: list[str], timeout: str, run: Run = kubectl, say: Say = say_now) -> Result:
    result = Result(namespace)

    def echo(*texts: str | None) -> None:  # kubectl's own output, when it has any
        text = next((t.strip() for t in texts if t and t.strip()), "")
        if text:
            say(text)

    listed = run(["-n", namespace, "get", RESOURCES, "-o", "json"])
    if listed.returncode != 0:
        result.unreadable = (listed.stderr or listed.stdout).strip() or f"kubectl exited {listed.returncode}"
        say(f"::error::Could not list the Deployments, StatefulSets and DaemonSets in namespace {namespace}: {result.unreadable}")
        return result
    found = workloads(json.loads(listed.stdout or "{}").get("items") or [])
    result.listed = [w.ref for w in found]
    if not found:
        say(f"::notice::No Deployment, StatefulSet or DaemonSet in namespace {namespace}: nothing to restart")
        return result
    for w in found:
        if w.skip:
            say(f"::warning::{w.ref} in namespace {namespace} is not restarted: {w.skip}")
            result.skipped.append(f"{w.ref} ({w.skip})")

    plan = waves([w for w in found if not w.skip], first)
    for number, wave in enumerate(plan, 1):
        say(f"Wave {number} of {len(plan)}: {' '.join(w.ref for w in wave)}")
        started = []
        for w in wave:
            r = run(["-n", namespace, "rollout", "restart", w.ref])
            echo(r.stdout, r.stderr)
            if r.returncode == 0:
                started.append(w)
            else:
                say(f"::error::{w.ref} could not be restarted: {(r.stderr or r.stdout).strip()}")
                result.failed.append(w.ref)
        # The rollouts run side by side; each wait ends when that one is done, so a wave takes as long as its slowest.
        for w in started:
            r = run(["-n", namespace, "rollout", "status", w.ref, f"--timeout={timeout}"])
            echo(r.stdout)
            if r.returncode == 0:
                result.ready.append(w.ref)
                continue
            say(f"::error::{w.ref} was not ready within {timeout} after its restart: {(r.stderr or r.stdout).strip()}")
            result.failed.append(w.ref)
            if w.selector:
                selector = ",".join(f"{k}={v}" for k, v in sorted(w.selector.items()))
                pods = run(["-n", namespace, "get", "pods", "-l", selector, "-o", "wide"])
                echo(pods.stdout, pods.stderr)
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n", 1)[0])
    parser.add_argument("--namespace", required=True)
    parser.add_argument("--first", action="append", default=[], metavar="IMAGE",
                        help="restart the workloads running this image (repository; a tag is ignored) first; repeatable")
    parser.add_argument("--timeout", default="5m", help="how long each rollout may take (kubectl rollout status)")
    parser.add_argument("--summary", help="append a Markdown summary to this file ($GITHUB_STEP_SUMMARY)")
    args = parser.parse_args(argv)
    result = restart_all(args.namespace, args.first, args.timeout)
    if args.summary:
        with open(args.summary, "a", encoding="utf-8") as f:
            f.write(result.markdown())
    return 0 if result.ok else 1


if __name__ == "__main__":
    sys.exit(main())
