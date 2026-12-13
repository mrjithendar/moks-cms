"""Emulator sidecars per lab run (D-231, KAN-96): the list, which run gets which emulator, the pod spec, the runner's
wait, the manager's switches and the fact-check flags."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from app.execution.lab import LabManager, build_lab_job, extract_verifiable_blocks, strip_verify_fence_attrs
from app.execution.lab_emulators import command_words, emulators, enabled_names, load, select
from app.lab_runner import wait_for_emulators

TEMPLATE = {"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "lab:{build}"}], "volumes": [{"name": "tmp", "emptyDir": {}}]}}}}
JOB = {"job_name": "seo-lab-x", "namespace": "jithendar", "capture": "none", "callback_url": "http://cb", "callback_token": "t", "deadline_s": 60, "ttl_s": 60}


def test_the_list_loads_pinned_by_digest_with_distinct_ports() -> None:
    cat = emulators()
    assert set(cat) == {"moto", "seaweedfs", "azurite", "fake-gcs", "postgres", "valkey", "mailpit", "wiremock", "toxiproxy"}
    ports = [p for e in cat.values() for p in e.ports]
    assert len(ports) == len(set(ports))
    for e in cat.values():
        assert "@sha256:" in e.image and e.check
        assert e.cpu and e.memory, f"{e.name}: sized (D-245)"


def test_every_emulator_image_is_the_ghcr_copy_of_a_mirrored_source() -> None:
    """Owner decision 2026-12-14: emulator images only in GHCR. The copy keeps the source's digest (D-245)."""
    import tomllib

    root = Path(__file__).resolve().parents[2]
    mirror = {}
    for line in (root / ".github" / "lab-emulator-images.txt").read_text(encoding="utf-8").splitlines():
        if line.strip() and not line.startswith("#"):
            tag, src = line.split()[:2]
            mirror[src] = tag
    raw = tomllib.loads((Path(__file__).resolve().parents[1] / "app" / "data" / "lab_emulators.toml").read_text(encoding="utf-8"))
    for name, e in raw["emulators"].items():
        assert e["source"] in mirror, f"{name}: source not in .github/lab-emulator-images.txt"
        assert e["image"] == f"ghcr.io/mrjithendar/lab-emulators:{mirror[e['source']]}@{e['source'].split('@')[1]}", name


def test_all_switches_on_every_emulator() -> None:
    assert enabled_names(["all"]) == list(emulators())
    assert enabled_names(["moto", "nosuch"]) == ["moto"]


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (("@sha256:9d6a", "@sha256:zz6a"), "pinned by digest"),
        (("ports = [5000]", "ports = [15001]"), "outside Istio"),
        (('cpu = "250m"', 'cpu = "lots"'), "CPU quantity"),
        (('memory = "256Mi"', 'memory = "256MB"'), "memory quantity"),
        (("ports = [5000]", "ports = [6379]"), "port 6379 is also moto's"),
        (('AWS_REGION = "us-east-1"', 'aws_region = "us-east-1"'), "lab_env must map UPPER_CASE"),
    ],
)
def test_the_list_refuses_bad_entries(tmp_path: Path, change: tuple[str, str], message: str) -> None:
    src = (Path(__file__).resolve().parents[1] / "app" / "data" / "lab_emulators.toml").read_text(encoding="utf-8")
    p = tmp_path / "lab_emulators.toml"
    p.write_text(src.replace(*change, 1), encoding="utf-8")
    with pytest.raises(ValueError, match=message):
        load(p)


@pytest.mark.parametrize(
    ("command", "tagged", "started", "off"),
    [
        ("aws s3 mb s3://x && aws s3 ls", [], ["moto"], []),
        ("python3 -c 'import boto3'", [], ["moto"], []),
        ("gsutil ls", [], ["fake-gcs"], []),
        ("az storage container list", [], [], ["azurite"]),  # not switched on
        ("PGPASSWORD=x psql -c 'select 1'", [], ["postgres"], []),
        ("curl -s $WIREMOCK_URL/__admin/mappings", ["valkey"], ["valkey", "wiremock"], []),
        ("echo hi", ["nosuch"], [], ["nosuch"]),
        ("echo hi", [], [], []),
    ],
)
def test_a_run_gets_the_emulators_its_command_needs_and_only_switched_on_ones(command: str, tagged: list[str], started: list[str], off: list[str]) -> None:
    got, got_off = select(command, tagged, ["moto", "fake-gcs", "postgres", "valkey", "wiremock"])
    assert ([e.name for e in got], got_off) == (started, off)


def test_the_scan_reads_the_commands_a_line_runs() -> None:
    assert command_words("FOO=1 sudo /usr/bin/psql -c x | grep y; (redis-cli ping)") == ["psql", "grep", "redis-cli"]


def test_a_sandbox_job_gets_each_emulator_as_a_native_sidecar_wired_to_the_lab() -> None:
    chosen, _ = select("aws s3 ls", ["postgres"], ["moto", "postgres"])
    job = build_lab_job(TEMPLATE, mode="sandbox", command="aws s3 ls", emulators=chosen, emulator_cpu="250m", emulator_memory="", emulator_wait_s=90, **JOB)
    pod = job["spec"]["template"]["spec"]
    sides = {c["name"]: c for c in pod["initContainers"]}
    assert list(sides) == ["emu-postgres", "emu-moto"]
    moto = sides["emu-moto"]
    assert moto["restartPolicy"] == "Always" and "@sha256:" in moto["image"]
    assert moto["securityContext"]["readOnlyRootFilesystem"] is True and moto["securityContext"]["runAsNonRoot"] is True
    # The setting wins where set (cpu); otherwise the emulator's own size from the list (memory, D-245).
    assert moto["resources"] == {"requests": {"cpu": "250m", "memory": "256Mi"}, "limits": {"cpu": "250m", "memory": "256Mi"}}
    assert sides["emu-postgres"]["resources"]["limits"] == {"cpu": "250m", "memory": "256Mi"}
    pg = sides["emu-postgres"]
    assert [m["mountPath"] for m in pg["volumeMounts"]] == ["/var/lib/postgresql/data", "/var/run/postgresql", "/tmp"]
    assert {v["name"] for v in pod["volumes"]} >= {"tmp", "emu-postgres-0", "emu-postgres-1", "emu-postgres-2", "emu-moto-0"}
    env = {e["name"]: e.get("value") for e in pod["containers"][0]["env"]}
    assert env["AWS_ENDPOINT_URL"] == "http://127.0.0.1:5000" and env["PGHOST"] == "127.0.0.1"
    assert env["LAB_EMULATORS"] == "postgres:5432,moto:5000" and env["LAB_EMULATOR_WAIT_SECONDS"] == "90"


def test_without_emulators_and_in_k3s_ro_the_pod_is_unchanged() -> None:
    plain = build_lab_job(TEMPLATE, mode="sandbox", command="echo", **JOB)
    assert "initContainers" not in plain["spec"]["template"]["spec"]
    chosen, _ = select("aws s3 ls", [], ["moto"])
    ro = build_lab_job(TEMPLATE, mode="k3s-ro", command="kubectl get pods", emulators=chosen, **JOB)
    assert "initContainers" not in ro["spec"]["template"]["spec"]
    assert "LAB_EMULATORS" not in {e["name"] for e in ro["spec"]["template"]["spec"]["containers"][0]["env"]}


def test_the_writer_can_tag_emulators_and_the_tag_is_removed_from_the_article() -> None:
    body = '```bash verify="sandbox" emulators="postgres, valkey"\npsql -c "select 1"\n```'
    (blk,) = extract_verifiable_blocks(body)
    assert blk.emulators == ("postgres", "valkey")
    assert strip_verify_fence_attrs(body) == '```bash\npsql -c "select 1"\n```'


def test_the_runner_waits_for_each_emulator_and_says_which_did_not_answer() -> None:
    up = {5000}
    assert wait_for_emulators("moto:5000", 1, connect=lambda p: p in up) == (["moto"], [])
    ready, errors = wait_for_emulators("moto:5000,postgres:5432", 0.6, connect=lambda p: p in up)
    assert ready == ["moto"] and errors == ["postgres did not answer on port 5432 within 0s"]


def _template(tmp_path: Path) -> str:
    p = tmp_path / "sandbox.yaml"
    p.write_text(json.dumps(TEMPLATE), encoding="utf-8")
    return str(p)


class _Kube:
    def __init__(self) -> None:
        self.jobs: list[dict[str, Any]] = []
        self.mgr: LabManager | None = None

    async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
        self.jobs.append(job)
        env = {e["name"]: e.get("value") for e in job["spec"]["template"]["spec"]["containers"][0]["env"]}
        assert self.mgr is not None
        emus = [x.split(":")[0] for x in env.get("LAB_EMULATORS", "").split(",") if x]
        self.mgr.submit_callback(env["LAB_CALLBACK_URL"].rsplit("/", 1)[-1], env["LAB_CALLBACK_TOKEN"], {"exit_code": 0, "stdout": "", "stderr": "", **({"emulators": emus} if emus else {})})

    async def delete_job(self, namespace: str, name: str) -> None:
        return None


async def test_only_switched_on_emulators_start_and_the_rest_are_named(tmp_path: Path) -> None:
    kube = _Kube()
    off = LabManager(kube, namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://cb", timeout_s=5)  # type: ignore[arg-type]
    kube.mgr = off
    res = await off.run(mode="sandbox", command="aws s3 ls")
    assert res["emulators_off"] == ["moto"] and "initContainers" not in kube.jobs[-1]["spec"]["template"]["spec"]
    on = LabManager(kube, namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://cb", timeout_s=5, emulators_enabled=["moto", "nosuch"], emulator_max_runs=1)  # type: ignore[arg-type]
    kube.mgr = on
    assert on.emulators_enabled == ["moto"]
    res = await on.run(mode="sandbox", command="aws s3 ls")
    assert res["emulators"] == ["moto"] and "emulators_off" not in res
    assert [c["name"] for c in kube.jobs[-1]["spec"]["template"]["spec"]["initContainers"]] == ["emu-moto"]


async def test_a_busy_emulator_slot_is_a_run_that_did_not_start(tmp_path: Path) -> None:
    kube = _Kube()
    mgr = LabManager(kube, namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://cb", timeout_s=1, start_timeout_s=1, emulators_enabled=["moto"], emulator_max_runs=1)  # type: ignore[arg-type]
    kube.mgr = mgr
    await mgr._emulator_slots.acquire()  # type: ignore[union-attr]  # another run holds the only slot
    res = await mgr.run(mode="sandbox", command="aws s3 ls")
    assert res["not_started"] is True and "every emulator slot was busy" in res["stderr"] and kube.jobs == []
    assert (await mgr.run(mode="sandbox", command="echo no emulator"))["exit_code"] == 0  # runs without emulators never wait


async def test_the_fact_check_says_verified_on_emulator_and_not_verified_when_it_is_off(web, monkeypatch: pytest.MonkeyPatch) -> None:
    from tests.test_drafting_and_lab import TWO_COMMANDS, _lab_flow

    async def lab(blk: Any) -> dict[str, Any]:
        if blk.command.startswith("sshd"):
            return {"exit_code": 0, "stdout": "ok", "stderr": "", "emulators": ["moto"]}
        return {"exit_code": 1, "stdout": "", "stderr": "connection refused", "emulators_off": ["postgres"]}

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=lab)
    await flow.verify()
    assert [(f["reason"], f["severity"]) for f in flow.state.document["fact_check_flags"]] == [
        ("Verified on emulator, not the real service: moto", "warning"),
        ("Not verified: the emulator it needs is not available (postgres is off (SEO_LAB_EMULATORS))", "warning"),
    ]

    from app.flows.lab_verify import lab_tag_note

    monkeypatch.setenv("SEO_LAB_EMULATORS", "")
    assert "Emulators (D-231)" not in lab_tag_note()
    monkeypatch.setenv("SEO_LAB_EMULATORS", "moto,postgres")
    note = lab_tag_note()
    assert "moto (AWS APIs" in note and "postgres (PostgreSQL 17)" in note and 'emulators="name,name"' in note
