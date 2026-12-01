"""seo-agent/Dockerfile, the crews image (moks-cms-runner): the execution manager, the run pods and the dispatcher
(D-114). Since D-117 it is the only image with the agent: the website image (the root Dockerfile) has none."""

from __future__ import annotations

import re

from tests.moks_cms import www


def _args(text: str) -> dict[str, str]:
    return dict(re.findall(r"^ARG ([A-Z0-9_]+)=(\S+)$", text, re.M))


def test_the_website_image_carries_no_agent() -> None:
    """D-117: the website image (root Dockerfile, moks-cms) is the web app only, and leaves seo-agent/ out of its build
    context, so a crews change never rebuilds it."""
    web = www("Dockerfile").read_text()
    code = "\n".join(line for line in web.splitlines() if not line.lstrip().startswith("#"))
    assert "seo-agent" not in code and "/srv" not in code and "/models" not in code
    assert [line.split()[1] for line in web.splitlines() if line.startswith("FROM ")] == ["node:26-trixie-slim"] * 3
    assert "seo-agent" in [line.strip() for line in www(".dockerignore").read_text().splitlines()]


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
