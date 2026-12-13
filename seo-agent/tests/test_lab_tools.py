"""The lab's tool list (app/data/lab_tools.toml, D-158): loading and checking it, installing from it, checking a built
image against it, and the places that read it (Dockerfile.lab, CI, the writer's instructions)."""

from __future__ import annotations

import hashlib
import io
import os
import stat
import tarfile
import zipfile
from pathlib import Path

import pytest

from app.execution.lab import missing_commands
from app.execution.lab_tools import ARCHES, LabTool, catalogue, check, install, install_tool, load

ROOT = Path(__file__).resolve().parents[2]


def _toml(tmp_path: Path, text: str) -> Path:
    p = tmp_path / "lab_tools.toml"
    p.write_text(text, encoding="utf-8")
    return p


SHA = {"amd64": "a" * 64, "arm64": "b" * 64}
GOOD = f'''
base_commands = ["curl"]

[tools.fake]
version = "1.0.0"
check = "fake version"
url = "https://example.test/fake_{{version}}_linux_{{arch}}.tar.gz"
member = "fake"
sha256 = {{ amd64 = "{SHA["amd64"]}", arm64 = "{SHA["arm64"]}" }}
'''


def test_the_list_in_the_repo_loads_and_has_both_architectures() -> None:
    cat = catalogue()
    names = [t.name for t in cat.tools]
    assert names[:4] == ["kubectl", "helm", "terraform", "tofu"]
    for t in cat.tools:
        assert sorted(t.sha256) == sorted(ARCHES)
        for arch in ARCHES:
            assert t.arch_names.get(arch, arch) in t.url_for(arch) and "{" not in t.url_for(arch)
    assert cat.tools[1].member_for("arm64") == "linux-arm64/helm"
    assert cat.describe().startswith("bash, coreutils, curl, jq, openssl")
    assert "terraform 1.17.3" in cat.describe() and "tofu 1.13.11" in cat.describe()


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (('arm64 = "' + "b" * 64 + '"', 'arm64 = "short"'), r"\[tools.fake\]: sha256 needs a 64-character"),
        (('member = "fake"\n', ""), r"\[tools.fake\]: member is needed for a .tar.gz, .tar.xz or .zip download"),
        (('check = "fake version"', 'check = "other version"'), r"\[tools.fake\]: check must run fake itself"),
        (("https://example.test", "http://example.test"), r"\[tools.fake\]: url must be https://"),
        (('version = "1.0.0"\n', ""), r"\[tools.fake\]: version is missing"),
        (('base_commands = ["curl"]', 'base_commands = ["fake"]'), r"\[tools.fake\]: the name must be a command name, not already in base_commands"),
    ],
)
def test_a_wrong_entry_is_refused_by_name(tmp_path: Path, change: tuple[str, str], message: str) -> None:
    assert load(_toml(tmp_path, GOOD)).tools[0].name == "fake"
    with pytest.raises(ValueError, match=message):
        load(_toml(tmp_path, GOOD.replace(*change)))


def _tool(url: str, data: bytes, member: str = "") -> tuple[LabTool, dict[str, bytes]]:
    digest = hashlib.sha256(data).hexdigest()
    tool = LabTool(name="fake", version="1.0.0", check="fake version", url=url, sha256={"amd64": digest, "arm64": digest}, member=member)
    return tool, {tool.url_for("amd64"): data}


def _tar(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def _zip(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, data in files.items():
            z.writestr(name, data)
    return buf.getvalue()


@pytest.mark.parametrize(
    ("url", "data", "member"),
    [
        ("https://example.test/fake-{arch}", b"\x7fELF binary", ""),
        ("https://example.test/fake-{arch}.tar.gz", _tar({"linux-amd64/fake": b"\x7fELF binary", "linux-amd64/LICENSE": b"MPL"}), "linux-{arch}/fake"),
        ("https://example.test/fake-{arch}.zip", _zip({"fake": b"\x7fELF binary", "LICENSE.txt": b"BSL"}), "fake"),
    ],
)
def test_install_takes_only_the_named_binary(tmp_path: Path, url: str, data: bytes, member: str) -> None:
    tool, served = _tool(url, data, member)
    path = install_tool(tool, "amd64", tmp_path, download=served.__getitem__)
    assert path == tmp_path / "fake" and path.read_bytes() == b"\x7fELF binary"
    assert stat.S_IMODE(path.stat().st_mode) == 0o755
    assert sorted(p.name for p in tmp_path.iterdir()) == ["fake"]


def test_a_download_that_does_not_match_its_sha256_is_refused(tmp_path: Path) -> None:
    tool, served = _tool("https://example.test/fake-{arch}", b"\x7fELF binary")
    tampered = {url: b"something else" for url in served}
    with pytest.raises(RuntimeError, match=r"fake 1.0.0 \(amd64\): the download's sha256 is .* refusing https://example.test/fake-amd64"):
        install_tool(tool, "amd64", tmp_path, download=tampered.__getitem__)
    assert not (tmp_path / "fake").exists()


def test_install_refuses_an_unknown_architecture(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="'386' is not one of amd64, arm64"):
        install(load(_toml(tmp_path, GOOD)), "386", tmp_path / "bin")


def test_check_wants_every_command_and_each_listed_version(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for name, out in {"fake": "Fake v1.0.0", "old": "Old v0.9.0", "bash": None}.items():
        script = bin_dir / name
        script.write_text('#!/bin/sh\nexec /bin/bash "$@"\n' if out is None else f"#!/bin/sh\necho '{out}'\n", encoding="utf-8")
        script.chmod(0o755)
    monkeypatch.setenv("PATH", str(bin_dir) + os.pathsep + "/bin")
    text = GOOD.replace('base_commands = ["curl"]', 'base_commands = ["no-such-command"]') + GOOD.split("\n\n", 1)[1].replace("fake", "old")
    problems = check(load(_toml(tmp_path, text)))
    assert problems == ["no-such-command: not on PATH", "old: `old version` does not show version 1.0.0: Old v0.9.0"]


def test_bash_naming_a_missing_command_is_told_apart_from_a_failure() -> None:
    err = "/bin/bash: line 1: terraform: command not found\n/bin/bash: line 2: tofu: command not found\n/bin/bash: line 3: terraform: command not found"
    assert missing_commands(127, err) == ["terraform", "tofu"]
    assert missing_commands(127, "bash: helmfile: command not found") == ["helmfile"]
    assert missing_commands(1, err) == []  # another exit code: the command ran and failed
    assert missing_commands(127, "/bin/bash: line 1: ./deploy.sh: No such file or directory") == []


def test_the_writer_is_told_exactly_what_the_sandbox_has() -> None:
    from app.flows.lab_verify import lab_tag_note

    note = lab_tag_note()
    assert f"the sandbox has only these commands: {catalogue().describe()}" in note
    assert "never tag a command that downloads anything" in note and "tools like" not in note


def test_the_lab_image_and_ci_take_their_tools_from_the_list() -> None:
    dockerfile = (ROOT / "seo-agent" / "Dockerfile.lab").read_text(encoding="utf-8")
    assert "COPY app/data/lab_tools.toml /srv/app/data/lab_tools.toml" in dockerfile
    assert "python3 /srv/app/execution/lab_tools.py install --arch" in dockerfile
    for tool in catalogue().tools:  # installed only through the list, never by a second download line
        assert f"/{tool.name}" not in dockerfile.replace("/srv/app/execution/lab_tools.py", "")
    ci = (ROOT / ".github" / "workflows" / "ci-moks-cms.yml").read_text(encoding="utf-8")
    assert ci.count("python3 /srv/app/execution/lab_tools.py check &&") == 2  # the PR build and the release build
    assert ci.count('lab_tools.py check --cache-tools "$ARCH"') == 1  # D-229: the cache tools, on the PR build


def test_the_linux_basics_and_python_base_set_are_on_the_list() -> None:
    """KAN-92: the tools articles use most are built into the image, and the writer is told about them."""
    cat = catalogue()
    for cmd in ("git", "make", "gcc", "g++", "rg", "yq", "dig", "nc", "strace", "node", "npm", "go", "shellcheck", "pytest", "ruff"):
        assert cmd in cat.base_commands, cmd
    assert cat.python_modules == ("requests", "httpx", "pydantic", "yaml", "pytest", "rich")
    assert cat.describe().endswith("; python3 can import requests, httpx, pydantic, yaml, pytest, rich")


def test_python_modules_must_be_module_names(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="python_modules must be a list of importable module names"):
        load(_toml(tmp_path, 'python_modules = ["not a module"]\n' + GOOD))
    assert load(_toml(tmp_path, 'python_modules = ["yaml", "os.path"]\n' + GOOD)).python_modules == ("yaml", "os.path")


def test_check_wants_every_python_module_to_import(tmp_path: Path) -> None:
    cat = load(_toml(tmp_path, 'python_modules = ["json", "no_such_module_kan92"]\nbase_commands = []\n'))
    problems = check(cat)
    assert len(problems) == 1 and problems[0].startswith("python module no_such_module_kan92: does not import")


def test_the_python_base_set_installs_only_with_hashes() -> None:
    dockerfile = (ROOT / "seo-agent" / "Dockerfile.lab").read_text(encoding="utf-8")
    assert "--require-hashes" in dockerfile and "COPY lab/python-base.txt" in dockerfile
    lock = (ROOT / "seo-agent" / "lab" / "python-base.txt").read_text(encoding="utf-8")
    pins = [ln for ln in lock.splitlines() if ln and not ln.startswith((" ", "#"))]
    assert pins and all("==" in ln for ln in pins)
    blocks = lock.split("\n\n") if "\n\n" in lock else [lock]
    assert all("--hash=sha256:" in b for b in blocks if "==" in b)
    ci = (ROOT / ".github" / "workflows" / "ci-moks-cms.yml").read_text(encoding="utf-8")
    assert ci.count("seo-agent/scripts/lab-image-size.sh") == 2  # the PR build and the release build


def test_the_lab_image_modules_import_only_what_the_lab_image_has() -> None:
    """The lab image copies a few app files and has no prometheus_client: a top-level import of app.metrics in a
    module the lab imports broke the lab image's smoke test (and so every release) after D-237."""
    import ast

    for rel in ("app/execution/lab.py", "app/lab_runner.py", "app/execution/lab_tools.py", "app/tool_cache.py"):
        tree = ast.parse((ROOT / "seo-agent" / rel).read_text(encoding="utf-8"))
        for node in tree.body:
            if isinstance(node, ast.ImportFrom) and node.module and node.module.split(".")[-1] == "metrics":
                raise AssertionError(f"{rel} imports metrics at module level")
