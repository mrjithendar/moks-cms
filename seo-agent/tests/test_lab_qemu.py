"""The lab's qemu failover layer (KAN-110): the other CPU type's build of the lab image on a node of this one."""

from __future__ import annotations

import json
from typing import Any

import pytest

from app.execution.lab_qemu import arch_image, emulation_note, lab_image, split_ref
from tests.conftest import FakeWebApp
from tests.test_drafting_and_lab import TWO_COMMANDS, _affinity, _failover_mgr, _FailoverKube, _lab_flow, _pod_on

ARM = "ghcr.io/x/lab@sha256:" + "c" * 64


async def test_qemu_runs_the_other_cpu_types_build_on_a_node_of_this_type(tmp_path) -> None:
    asked: list[tuple[str, str]] = []

    async def resolve(image: str, arch: str) -> str:
        asked.append((image, arch))
        return ARM

    # Under qemu the runner reports the guest's CPU type: the manager must not learn worker-1 = arm64 from it.
    answer = {"exit_code": 0, "stdout": "aarch64", "stderr": "", "node": "worker-1", "arch": "arm64"}
    plan = [_pod_on("worker-1", "waiting", reason="ErrImagePull"), _pod_on("worker-1", "running", image_id=ARM)]
    kube = _FailoverKube(plan, answer)
    mgr = _failover_mgr(tmp_path, kube, ("node", "qemu"))
    mgr._arch_image = resolve
    mgr._node_arch = {"worker-1": "amd64", "worker-2": "amd64"}
    res = await mgr.run(mode="sandbox", command="uname -m")
    assert (res["exit_code"], res["stdout"]) == (0, "aarch64")
    assert asked == [("moks-cms-lab:test", "arm64")]
    # D-406: the node layer is skipped (one dedicated worker); qemu reruns on the same worker.
    assert res["failover_tried"] == ["another node: skipped (Lab Jobs run only on the dedicated worker linux-lab, D-406)", "the other CPU type under qemu (arm64 on amd64): started"]
    assert res["failover"] == ["the other CPU type under qemu (arm64 on amd64)"]
    assert res["emulation"] == "ran under qemu emulation (arm64 on amd64)"
    job = kube.jobs[1]
    assert job["spec"]["template"]["spec"]["containers"][0]["image"] == ARM
    # Any node of the host's type, the failed one too; never a real arm64 node (that would not be emulation).
    assert _affinity(job) == [{"key": "kubernetes.io/arch", "operator": "NotIn", "values": ["arm64"]}]
    assert job["spec"]["template"]["spec"]["nodeSelector"]["moks.io/workload"] == "lab"
    assert mgr._node_arch == {"worker-1": "amd64", "worker-2": "amd64"} and mgr._good_image == ""
    # The same time limit as any run (no limit of its own for emulated runs: the owner's, unset).
    assert job["spec"]["activeDeadlineSeconds"] == kube.jobs[0]["spec"]["activeDeadlineSeconds"]


async def test_qemu_is_skipped_and_said_without_the_nodes_cpu_type_or_an_image(tmp_path) -> None:
    async def none(image: str, arch: str) -> str:
        raise ValueError("lab:test has no linux/arm64 build")

    kube = _FailoverKube([_pod_on("worker-1", "waiting", reason="ErrImagePull")] * 2, {})
    mgr = _failover_mgr(tmp_path, kube, ("qemu",))
    mgr._arch_image = none
    res = await mgr.run(mode="sandbox", command="echo ok")
    assert res["failover_tried"] == ["the other CPU type under qemu: skipped (the failed node's CPU type is not known yet)"]
    mgr._node_arch = {"worker-1": "amd64"}
    res = await mgr.run(mode="sandbox", command="echo ok")
    assert res["failover_tried"] == ["the other CPU type under qemu: skipped (no arm64 lab image: lab:test has no linux/arm64 build)"]
    assert res["not_started"] and len(kube.jobs) == 2


async def test_arch_image_reads_the_index_with_an_anonymous_token() -> None:
    index = {"manifests": [{"digest": "sha256:" + "a" * 64, "platform": {"os": "linux", "architecture": "amd64"}}, {"digest": "sha256:" + "b" * 64, "platform": {"os": "linux", "architecture": "arm64", "variant": "v8"}}]}
    calls: list[tuple[str, dict[str, str]]] = []

    async def fetch(url: str, headers: dict[str, str]) -> tuple[int, dict[str, str], bytes]:
        calls.append((url, headers))
        if url.startswith("https://ghcr.io/token"):
            return 200, {}, json.dumps({"token": "t"}).encode()
        if headers.get("Authorization") != "Bearer t":
            return 401, {"www-authenticate": 'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:o/lab:pull"'}, b""
        return 200, {}, json.dumps(index).encode()

    assert await arch_image("ghcr.io/o/lab:latest", "arm64", fetch) == "ghcr.io/o/lab@sha256:" + "b" * 64
    assert calls[0][0] == "https://ghcr.io/v2/o/lab/manifests/latest"
    assert calls[1][0] == "https://ghcr.io/token?service=ghcr.io&scope=repository%3Ao%2Flab%3Apull"
    with pytest.raises(ValueError, match="no linux/riscv64 build"):
        await arch_image("ghcr.io/o/lab:latest", "riscv64", fetch)


def test_image_references_and_the_report_line() -> None:
    assert split_ref("ghcr.io/o/lab:1.2") == ("ghcr.io/o/lab", "ghcr.io", "o/lab", "1.2")
    assert split_ref("busybox") == ("busybox", "docker.io", "library/busybox", "latest")
    assert split_ref("localhost:5000/lab@sha256:ab")[1:] == ("localhost:5000", "lab", "sha256:ab")
    template = {"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "ghcr.io/o/lab:{build}"}]}}}}
    assert lab_image(template, "abc") == "ghcr.io/o/lab:abc"
    assert emulation_note("arm64", "amd64") == "ran under qemu emulation (arm64 on amd64)"


async def test_a_run_under_qemu_is_a_warning_that_says_so(web: FakeWebApp) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 0, "stdout": "ok", "stderr": "", "failover": ["the other CPU type under qemu (arm64 on amd64)"], "emulation": "ran under qemu emulation (arm64 on amd64)"}

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=lab)
    await flow.verify()
    reasons = {f["reason"] for f in flow.state.document["fact_check_flags"]}
    assert reasons == {"Verified after a lab failover, on the other CPU type under qemu (arm64 on amd64); ran under qemu emulation (arm64 on amd64)"}


def test_the_setting_and_the_metric_know_the_qemu_layer() -> None:
    from app.config import load_settings
    from app.metrics import lab_failover_layer

    assert load_settings({"SEO_LAB_FAILOVER": "node,qemu"}).lab_failover == ("node", "qemu")
    assert lab_failover_layer("the other CPU type under qemu (arm64 on amd64)") == "qemu"
    assert lab_failover_layer("the other CPU type (not amd64)") == "arch"
