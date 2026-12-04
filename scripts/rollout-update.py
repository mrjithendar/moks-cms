#!/usr/bin/env python3
"""Rolling update: set the workloads of a namespace that run these images to the given digests, and wait for each.

  python3 scripts/rollout-update.py --namespace jithendar \
      --image ghcr.io/mrjithendar/moks-cms@sha256:... --image ghcr.io/mrjithendar/moks-cms-runner@sha256:... \
      [--timeout 5m] [--summary "$GITHUB_STEP_SUMMARY"]                                       (KUBECONFIG set)

D-167 (owner, 2026-12-04): a moks-cms release rolls out its images, it does not restart the namespace. The workloads
(Deployments, StatefulSets, DaemonSets) come from the cluster, not from Git. A container whose image is from the same
repository as an --image (any tag or digest) is set to that pinned image with `kubectl set image`: the pod template
changes, so Kubernetes replaces the pods by the workload's own update strategy (jithendar: one new pod ready before an
old one goes, maxUnavailable 0). Nothing else is touched: a workload running none of these images (the practice
executor) keeps its pods, and so does one whose pods already run that digest (they pulled :latest after it was
pushed), so a release of the web app alone never moves the SEO agent.

Order: the workloads of the first --image, then those of the second, and so on; a later group starts only once the
earlier ones are ready. For jithendar the web app comes first: it applies the database migrations the agent needs.
If an earlier group is not ready, the later ones are left as they are.

Not updated, with a warning: a paused Deployment, and a StatefulSet or DaemonSet whose update strategy is OnDelete.

Exits 1 when the list cannot be read, an --image is not pinned to a digest, a change is refused, or a workload is not
ready within --timeout (its pods are printed; its old pods keep serving, and `kubectl rollout undo` goes back).
Prints GitHub Actions annotations. Standard library only. KUBECTL overrides the kubectl binary. Tests:
scripts/tests/test_rollout_update.py.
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
    print(text, flush=True)  # in CI stdout is a pipe: unflushed lines all carry the time the step ended


def kubectl(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run([os.environ.get("KUBECTL", "kubectl"), *args], capture_output=True, text=True, check=False)


def repository(image: str) -> str:
    """ghcr.io/x/y:tag, ghcr.io/x/y@sha256:... or registry:5000/x/y → the image's repository, without tag or digest."""
    name = image.split("@", 1)[0]
    return name[: name.rfind(":")] if name.rfind(":") > name.rfind("/") else name


def digest(image: str) -> str:
    """ghcr.io/x/y@sha256:abc (or a pod's imageID, docker-pullable://ghcr.io/x/y@sha256:abc) → sha256:abc, else ""."""
    return image.rsplit("@", 1)[1] if "@" in image else ""


@dataclass
class Container:
    name: str
    image: str


@dataclass
class Workload:
    ref: str  # kind/name, as kubectl takes it
    containers: list[Container]  # init containers too: kubectl set image finds both by name
    selector: dict[str, str]
    skip: str = ""  # why it is not updated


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
            containers=[Container(c.get("name", ""), c.get("image", ""))
                        for c in [*(pod.get("initContainers") or []), *(pod.get("containers") or [])]],
            selector=(spec.get("selector") or {}).get("matchLabels") or {},
        )
        if kind == "deployment" and spec.get("paused"):
            w.skip = "it is paused (kubectl rollout resume it first)"
        elif kind != "deployment" and (spec.get("updateStrategy") or {}).get("type") == "OnDelete":
            w.skip = "its update strategy is OnDelete, so its pods change only when they are deleted"
        found.append(w)
    return sorted(found, key=lambda w: w.ref)


def changes(w: Workload, images: list[str]) -> dict[str, str]:
    """Container name → the --image it should run, for every container running one of these images' repositories."""
    by_repo = {repository(i): i for i in images}
    return {c.name: by_repo[repository(c.image)] for c in w.containers if repository(c.image) in by_repo}


def group_of(w: Workload, images: list[str]) -> int:
    """The position of the first --image this workload runs, or -1 for none."""
    repos = {repository(c.image) for c in w.containers}
    return next((n for n, i in enumerate(images) if repository(i) in repos), -1)


def pods_run(pods: list[dict], wanted: dict[str, str]) -> bool:
    """Every live pod has, for every container in `wanted`, a status whose imageID is that image's digest."""
    live = [p for p in pods if not (p.get("metadata") or {}).get("deletionTimestamp")]
    if not live:
        return False
    for p in live:
        status = p.get("status") or {}
        ids = {s.get("name"): s.get("imageID") or ""
               for s in [*(status.get("initContainerStatuses") or []), *(status.get("containerStatuses") or [])]}
        if any(digest(ids.get(name, "")) != digest(image) for name, image in wanted.items()):
            return False
    return True


@dataclass
class Result:
    namespace: str
    images: list[str] = field(default_factory=list)
    listed: list[str] = field(default_factory=list)
    updated: list[str] = field(default_factory=list)
    current: list[str] = field(default_factory=list)  # already on the image: not touched
    other: list[str] = field(default_factory=list)  # runs none of the images: not touched
    failed: list[str] = field(default_factory=list)
    held: list[str] = field(default_factory=list)  # a later group, not started because an earlier one failed
    skipped: list[str] = field(default_factory=list)
    unreadable: str = ""

    @property
    def ok(self) -> bool:
        return not self.unreadable and not self.failed

    def markdown(self) -> str:
        lines = [f"### Rolling update in namespace {self.namespace}", ""]
        lines += [f"- Image: `{i}`" for i in self.images]
        if self.unreadable:
            lines.append(f"- Could not list the workloads: {self.unreadable}")
            return "\n".join(lines) + "\n"
        if not self.listed:
            lines.append("- No Deployment, StatefulSet or DaemonSet in the namespace: nothing updated.")
        for label, refs in (("Updated and ready", self.updated),
                            ("Already on that image, not touched", self.current),
                            ("Run none of these images, not touched", self.other),
                            ("**Not ready or not updated**", self.failed),
                            ("Not updated, an earlier group was not ready", self.held)):
            if refs:
                lines.append(f"- {label}: {' '.join(refs)}")
        if self.skipped:
            lines.append(f"- Not updated: {'; '.join(self.skipped)}")
        return "\n".join(lines) + "\n"


def update_all(namespace: str, images: list[str], timeout: str, run: Run = kubectl, say: Say = say_now) -> Result:
    result = Result(namespace, images=list(images))

    def echo(*texts: str | None) -> None:  # kubectl's own output, when it has any
        text = next((t.strip() for t in texts if t and t.strip()), "")
        if text:
            say(text)

    def pods(w: Workload, output: str = "json") -> subprocess.CompletedProcess | None:
        if not w.selector:
            return None
        selector = ",".join(f"{k}={v}" for k, v in sorted(w.selector.items()))
        return run(["-n", namespace, "get", "pods", "-l", selector, "-o", output])

    unpinned = [i for i in images if not digest(i)]
    if unpinned:
        result.unreadable = f"not pinned to a digest: {' '.join(unpinned)}"
        say(f"::error::Every --image must name a digest (repository@sha256:...); {result.unreadable}")
        return result

    listed = run(["-n", namespace, "get", RESOURCES, "-o", "json"])
    if listed.returncode != 0:
        result.unreadable = (listed.stderr or listed.stdout).strip() or f"kubectl exited {listed.returncode}"
        say(f"::error::Could not list the Deployments, StatefulSets and DaemonSets in namespace {namespace}: {result.unreadable}")
        return result
    found = workloads(json.loads(listed.stdout or "{}").get("items") or [])
    result.listed = [w.ref for w in found]
    result.other = [w.ref for w in found if group_of(w, images) < 0]
    for w in found:
        if w.skip and group_of(w, images) >= 0:
            say(f"::warning::{w.ref} in namespace {namespace} is not updated: {w.skip}")
            result.skipped.append(f"{w.ref} ({w.skip})")

    for number, image in enumerate(images):
        group = [w for w in found if not w.skip and group_of(w, images) == number]
        if not group:
            say(f"No workload in namespace {namespace} runs {repository(image)}")
            continue
        if result.failed:
            say(f"::warning::{' '.join(w.ref for w in group)} not updated to {image}: {' '.join(result.failed)} was not ready")
            result.held += [w.ref for w in group]
            continue
        say(f"{repository(image)}: {' '.join(w.ref for w in group)}")
        waiting = []
        for w in group:
            wanted = changes(w, images)
            differ = {name: i for name, i in wanted.items()
                      if next(c.image for c in w.containers if c.name == name) != i}
            if not differ:  # set earlier (a re-run): wait for it, so a rollout that never became ready still fails
                waiting.append(w)
                continue
            listed_pods = pods(w)
            if listed_pods is not None and listed_pods.returncode == 0 and pods_run(
                    json.loads(listed_pods.stdout or "{}").get("items") or [], differ):
                say(f"{w.ref} already runs {' '.join(sorted(set(differ.values())))}: not touched")
                result.current.append(w.ref)
                continue
            r = run(["-n", namespace, "set", "image", w.ref, *(f"{name}={i}" for name, i in sorted(differ.items()))])
            echo(r.stdout, r.stderr)
            if r.returncode == 0:
                waiting.append(w)
            else:
                say(f"::error::{w.ref} could not be set to {' '.join(sorted(set(differ.values())))}: {(r.stderr or r.stdout).strip()}")
                result.failed.append(w.ref)
        # The rollouts run side by side; each wait ends when that one is done, so a group takes as long as its slowest.
        for w in waiting:
            r = run(["-n", namespace, "rollout", "status", w.ref, f"--timeout={timeout}"])
            echo(r.stdout)
            if r.returncode == 0:
                result.updated.append(w.ref)
                continue
            say(f"::error::{w.ref} was not ready within {timeout}: {(r.stderr or r.stdout).strip()}. Its old pods keep "
                f"serving; `kubectl -n {namespace} rollout undo {w.ref}` goes back to the image before.")
            result.failed.append(w.ref)
            wide = pods(w, "wide")
            if wide is not None:
                echo(wide.stdout, wide.stderr)
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n", 1)[0])
    parser.add_argument("--namespace", required=True)
    parser.add_argument("--image", action="append", default=[], required=True, metavar="REPOSITORY@sha256:DIGEST",
                        help="set the containers running this repository to this pinned image; repeatable, in order")
    parser.add_argument("--timeout", default="5m", help="how long each rollout may take (kubectl rollout status)")
    parser.add_argument("--summary", help="append a Markdown summary to this file ($GITHUB_STEP_SUMMARY)")
    args = parser.parse_args(argv)
    result = update_all(args.namespace, args.image, args.timeout)
    if args.summary:
        with open(args.summary, "a", encoding="utf-8") as f:
            f.write(result.markdown())
    return 0 if result.ok else 1


if __name__ == "__main__":
    sys.exit(main())
