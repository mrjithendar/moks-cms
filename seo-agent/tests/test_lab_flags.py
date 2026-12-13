"""D-230 (KAN-95): what the lab cannot verify is a warning that says why; emulator, fallback and version differences
are warnings; a tool on no list gets a proposed addition; the writer is told what not to mark."""

from __future__ import annotations

from typing import Any

import pytest

from app.execution.lab_limits import CLOUD, CLUSTER, DAEMON, HOSTS, PROVIDERS, SYSTEMD, named_versions, needs_outside, version_differs
from app.flows.lab_verify import lab_tag_note
from tests.conftest import FakeWebApp
from tests.test_drafting_and_lab import _lab_flow


@pytest.mark.parametrize(
    ("command", "mode", "need"),
    [
        ("docker run --rm alpine echo hi", "sandbox", DAEMON),
        ("sudo docker build -t x .", "sandbox", DAEMON),
        ("docker --version", "sandbox", None),
        ("terraform init && terraform plan", "sandbox", PROVIDERS),
        ("terraform fmt -check && terraform validate", "sandbox", None),
        ("terraform plan -help", "sandbox", None),
        ("aws s3 ls", "sandbox", CLOUD),
        ("aws --version", "sandbox", None),
        ("aws --endpoint-url http://moto:5000 s3 ls", "sandbox", None),
        ("AWS_ENDPOINT_URL=http://moto:5000 aws s3 ls", "sandbox", None),
        ("echo x && gcloud compute instances list", "sandbox", CLOUD),
        ("kubectl get pods -A", "sandbox", CLUSTER),
        ("kubectl get pods -A", "k3s-ro", None),
        ("kubectl create deploy web --image=nginx --dry-run=client -o yaml", "sandbox", None),
        ("helm template ./chart | kubeconform -strict", "sandbox", None),
        ("helm install web ./chart", "sandbox", CLUSTER),
        ("kustomize build overlays/prod", "sandbox", None),
        ("ansible-playbook -i inventory site.yml", "sandbox", HOSTS),
        ("ansible-playbook site.yml --syntax-check", "sandbox", None),
        ("systemctl status nginx", "sandbox", SYSTEMD),
        ("jq . data.json | sort | uniq -c", "sandbox", None),
    ],
)
def test_commands_that_need_what_the_lab_lacks_are_told_apart(command: str, mode: str, need: str | None) -> None:
    assert needs_outside(command, mode) == need


def test_versions_the_article_names() -> None:
    text = "We pin Terraform 1.9 here; later terraform v1.10.2 fixed it. Helm 3 is old, use helm v3.14.0."
    assert named_versions(text, "terraform") == ["1.9", "1.10.2"]
    assert named_versions(text, "helm") == ["3.14.0"]
    assert named_versions("terraformer 1.2", "terraform") == []
    assert version_differs("1.9", "1.17.3") and not version_differs("1.17", "1.17.3") and not version_differs("v1.17.3", "1.17.3")


async def test_each_kind_of_result_gets_its_own_flag(web: FakeWebApp) -> None:
    body = (
        "## Setup\n\nThis guide uses Helm v3.9.0.\n\n"
        '```bash verify="sandbox"\ndocker run --rm alpine true\n```\n\n'
        '```bash verify="sandbox"\nhelm version --short\n```\n\n'
        '```bash verify="sandbox"\naws --endpoint-url http://moto:5000 --version\n```\n\n'
        '```bash verify="sandbox"\nzork --help\n```'
    )
    ran: list[str] = []

    async def lab(blk: Any) -> dict[str, Any]:
        ran.append(blk.command)
        if blk.command.startswith("zork"):
            return {"exit_code": 127, "stdout": "", "stderr": "/bin/bash: line 1: zork: command not found\n"}
        if blk.command.startswith("aws"):
            return {"exit_code": 0, "stdout": "aws-cli/2", "stderr": "", "emulators": ["moto"]}
        return {"exit_code": 0, "stdout": "v3.17.2", "stderr": ""}

    flow = _lab_flow(web, body, lab_run=lab)
    await flow.verify()
    flags = [(f["claim"], f["reason"], f["severity"]) for f in flow.state.document["fact_check_flags"]]
    assert "docker run --rm alpine true" not in ran  # never sent to the lab
    assert flags == [
        ("docker run --rm alpine true", "Can't verify in the lab: the command needs a container daemon (Docker or Podman), which the lab does not have", "warning"),
        ("helm version --short", "Verified with helm v3.17.2, but the article names helm 3.9.0: its output may differ", "warning"),
        ("aws --endpoint-url http://moto:5000 --version", "Verified on emulator, not the real service: moto", "warning"),
        (
            "zork --help",
            "Not verified: the lab has no zork (its tools are listed in seo-agent/app/data/lab_tools.toml). Proposed addition: [tools.zork] in "
            "seo-agent/app/data/lab_tools.toml (version, download URL, sha256 from the project's published checksums)",
            "warning",
        ),
    ]
    assert all(sev == "warning" for *_, sev in flags)


def test_the_writer_is_told_what_the_lab_cannot_verify() -> None:
    note = lab_tag_note()
    assert "no container daemon, cloud credentials, Kubernetes cluster" in note and "can't verify in the lab" in note
