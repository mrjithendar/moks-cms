"""seo-agent/Dockerfile, the Ubuntu image of the execution manager and the run pods (D-114): the parts that must not
drift from the moks-cms Dockerfile, and the rules the pods rely on."""

from __future__ import annotations

import re

from tests.moks_cms import www

PINS = ("MODEL_REPO", "MODEL_REV", "MODEL_SHA256", "TOKENIZER_SHA256", "RERANKER_REPO", "RERANKER_REV", "RERANKER_FILE", "RERANKER_SHA256")


def _args(text: str) -> dict[str, str]:
    return dict(re.findall(r"^ARG ([A-Z0-9_]+)=(\S+)$", text, re.M))


def test_both_images_carry_the_same_models() -> None:
    web, runner = _args(www("Dockerfile").read_text()), _args(www("seo-agent/Dockerfile").read_text())
    assert {p: runner[p] for p in PINS} == {p: web[p] for p in PINS}


def test_the_bases_are_pinned_by_digest_and_the_image_runs_as_nobody_special() -> None:
    text = www("seo-agent/Dockerfile").read_text()
    outside = [line.split()[1] for line in text.splitlines() if line.startswith("FROM ") and line.split()[1] not in ("base",)]
    assert len(outside) == 2 and all(re.search(r"@sha256:[0-9a-f]{64}$", image) for image in outside)
    assert outside[0].startswith("ubuntu:26.04@")
    assert re.search(r"^USER 10001:10001$", text, re.M) and 'CMD ["python", "-m", "app.runner"]' in text
    assert "node" not in [line.split()[1].split(":")[0] for line in text.splitlines() if line.startswith("FROM ")]


def test_the_python_version_is_the_one_the_service_supports() -> None:
    assert _args(www("seo-agent/Dockerfile").read_text())["PYTHON_VERSION"].startswith("3.13.")


def test_apt_falls_back_to_a_mirror_when_the_ubuntu_archive_does_not_answer() -> None:
    # 2026-11-30: archive.ubuntu.com and security.ubuntu.com timed out for hours and every release failed at this step.
    text = www("seo-agent/Dockerfile").read_text()
    base = text.split(" AS base\n", 1)[1].split("\nFROM ", 1)[0]
    assert "--error-on=any" in base  # a failed index download must count as a failure, or there is nothing to fall back on
    assert base.index('for mirror in ""') < base.index("http://azure.archive.ubuntu.com/ubuntu/") < base.index("http://mirrors.edge.kernel.org/ubuntu/")
    assert "/etc/apt/sources.list.d/ubuntu.sources" in base  # Signed-By stays: only the URIs change
