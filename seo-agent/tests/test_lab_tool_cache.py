"""The lab's tool cache and run-time installs (D-225, KAN-93): `install = "cache"` tools are fetched from the in-cluster
cache (app/tool_cache.py), which downloads only the list's URLs and checks every sha256; the lab runner checks again,
falls back to drop-in tools, and retries once after bash says a listed tool is missing."""

from __future__ import annotations

import hashlib
import io
import tarfile
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from app.execution.lab import build_lab_job
from app.execution.lab_tools import Catalogue, catalogue, commands_in, fetch_from_cache, install, load
from app.lab_runner import Installer, run_sandbox
from app.tool_cache import ToolCache, make_handler


def _tool_tgz(name: str, script: str) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        data = f"#!/bin/sh\n{script}\n".encode()
        info = tarfile.TarInfo(name)
        info.size, info.mode = len(data), 0o755
        tf.addfile(info, io.BytesIO(data))
    return buf.getvalue()


FAKE = _tool_tgz("faketool", "echo faketool ran $@")
ALT = _tool_tgz("alttool", "echo alttool ran $@")
SHA = hashlib.sha256(FAKE).hexdigest()
ALT_SHA = hashlib.sha256(ALT).hexdigest()


def _cat(tmp_path: Path, *, fake_sha: str = SHA, extra: str = "") -> Catalogue:
    text = f'''
base_commands = []

[tools.faketool]
version = "1.0.0"
check = "faketool --version"
url = "https://example.test/faketool_{{version}}_{{arch}}.tar.gz"
member = "faketool"
sha256 = {{ amd64 = "{fake_sha}", arm64 = "{fake_sha}" }}
install = "cache"
fallbacks = ["alttool"]

[tools.alttool]
version = "2.0.0"
check = "alttool --version"
url = "https://example.test/alttool_{{version}}_{{arch}}.tar.gz"
member = "alttool"
sha256 = {{ amd64 = "{ALT_SHA}", arm64 = "{ALT_SHA}" }}
install = "cache"
{extra}'''
    p = tmp_path / "lab_tools.toml"
    p.write_text(text, encoding="utf-8")
    return load(p)


def _downloads(calls: list[str], fail: set[str] = frozenset()):  # type: ignore[assignment]
    def download(url: str) -> bytes:
        calls.append(url)
        if any(f in url for f in fail):
            raise RuntimeError(f"could not download {url}")
        return ALT if "alttool" in url else FAKE

    return download


# --- The list ------------------------------------------------------------------------------------------------------


def test_the_fake_list_loads(tmp_path: Path) -> None:
    cat = _cat(tmp_path)
    assert [t.name for t in cat.cache_tools()] == ["faketool", "alttool"]
    assert cat.tool("faketool").fallbacks == ("alttool",) and cat.tool("faketool").compat == "drop-in"  # type: ignore[union-attr]


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (('install = "cache"\nfallbacks', 'install = "web"\nfallbacks'), "install must be one of image, cache"),
        (('fallbacks = ["alttool"]', 'fallbacks = ["nothing"]'), "fallbacks nothing are not on the list"),
        (('fallbacks = ["alttool"]', 'fallbacks = ["alttool"]\ncompat = "none"'), "compat must be drop-in"),
        (('fallbacks = ["alttool"]', 'fallbacks = ["alttool"]\ncompat = "rewrite"'), "compat must be one of drop-in, none"),
    ],
)
def test_the_list_refuses_bad_install_fields(tmp_path: Path, change: tuple[str, str], message: str) -> None:
    _cat(tmp_path)
    p = tmp_path / "lab_tools.toml"
    p.write_text(p.read_text(encoding="utf-8").replace(*change, 1), encoding="utf-8")
    with pytest.raises(ValueError, match=message):
        load(p)


def test_cache_tools_are_offered_only_when_the_cache_is_on_and_never_built_into_the_image(tmp_path: Path) -> None:
    cat = catalogue()
    names = [t.name for t in cat.cache_tools()]
    assert {"kustomize", "sops"} <= set(names)
    assert "kustomize" not in cat.describe() and "kustomize v5.8.3" in cat.describe(cache_on=True)
    assert "installed when a command needs them: " in cat.describe(cache_on=True)
    assert "kustomize" not in cat.commands()
    small = _cat(tmp_path)
    assert install(small, "amd64", tmp_path / "bin", download=lambda u: pytest.fail(f"downloaded {u}")) == []


@pytest.mark.parametrize(
    ("command", "names"),
    [
        ("aws s3 ls | jq .", ["aws", "jq"]),
        ("FOO=1 sudo kustomize build . && echo ok", ["kustomize", "echo"]),
        ("(cd x; sops -d f)", ["cd", "sops"]),
        ("echo $(kubectl get po)", ["echo", "kubectl"]),
        ("/usr/local/bin/helm version\nhelm list", ["helm"]),
        ("# a comment only", []),
        ("time -p terraform version || tofu version", ["terraform", "tofu"]),
    ],
)
def test_the_scan_finds_the_commands_a_line_runs(command: str, names: list[str]) -> None:
    assert commands_in(command) == names


# --- The cache service ---------------------------------------------------------------------------------------------


def test_the_cache_downloads_only_listed_files_once_and_checks_them(tmp_path: Path) -> None:
    calls: list[str] = []
    cache = ToolCache(_cat(tmp_path), tmp_path / "store", download=_downloads(calls))
    assert cache.lookup("faketool", "9.9.9", "amd64") is None  # not the listed version
    assert cache.lookup("faketool", "1.0.0", "386") is None
    assert cache.lookup("curl", "1.0.0", "amd64") is None
    tool = cache.lookup("faketool", "1.0.0", "arm64")
    assert tool is not None
    assert cache.get(tool, "arm64") == (FAKE, "download")
    assert cache.get(tool, "arm64") == (FAKE, "cache")
    assert calls == ["https://example.test/faketool_1.0.0_arm64.tar.gz"]
    # A damaged copy on disk is never served: fetched again.
    (tmp_path / "store" / "faketool" / "1.0.0" / "arm64" / "file").write_bytes(b"broken")
    assert cache.get(tool, "arm64") == (FAKE, "download") and len(calls) == 2


def test_the_cache_refuses_a_download_whose_sha256_is_not_the_lists(tmp_path: Path) -> None:
    cache = ToolCache(_cat(tmp_path, fake_sha="c" * 64), tmp_path / "store", download=_downloads([]))
    tool = cache.lookup("faketool", "1.0.0", "amd64")
    with pytest.raises(RuntimeError, match="the list says cccc"):
        cache.get(tool, "amd64")  # type: ignore[arg-type]
    assert not (tmp_path / "store" / "faketool" / "1.0.0" / "amd64" / "file").exists()


@pytest.fixture
def cache_server(tmp_path: Path):
    calls: list[str] = []
    cat = _cat(tmp_path)
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(ToolCache(cat, tmp_path / "store", download=_downloads(calls))))
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{server.server_address[1]}", cat, calls
    server.shutdown()


def test_the_cache_serves_over_http_and_says_404_for_anything_off_the_list(cache_server) -> None:
    url, _, _ = cache_server
    with urllib.request.urlopen(f"{url}/healthz") as r:  # noqa: S310 - a local test server
        assert r.status == 200
    with urllib.request.urlopen(f"{url}/tools/faketool/1.0.0/amd64") as r:  # noqa: S310 - a local test server
        assert r.read() == FAKE and r.headers["X-Sha256"] == SHA and r.headers["X-Cache"] == "download"
    for path in ("/tools/faketool/2.0.0/amd64", "/tools/../etc/passwd", "/tools/curl/1/amd64", "/anything"):
        with pytest.raises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(f"{url}{path}")  # noqa: S310 - a local test server
        assert e.value.code == 404


# --- The lab run ---------------------------------------------------------------------------------------------------


def test_the_runner_refuses_a_cached_file_with_the_wrong_sha256(tmp_path: Path) -> None:
    cat = _cat(tmp_path, fake_sha="d" * 64)
    with pytest.raises(RuntimeError, match="from the tool cache has sha256"):
        fetch_from_cache(cat.tool("faketool"), "amd64", "http://cache", tmp_path / "tools", download=lambda u: FAKE)  # type: ignore[arg-type]


def test_a_command_installs_what_it_needs_and_runs(cache_server, tmp_path: Path) -> None:
    url, cat, calls = cache_server
    inst = Installer(cat, url, "amd64", tmp_path / "scratch" / "tools")
    (tmp_path / "scratch").mkdir()
    rc, out, err, report = run_sandbox("faketool hello | cat", 20, url, scratch_root=str(tmp_path / "scratch"), installer=inst)
    assert (rc, out.strip(), err) == (0, "faketool ran hello", "")
    assert report == {"installed": ["faketool 1.0.0"], "fallbacks": [], "install_errors": []}
    assert calls == ["https://example.test/faketool_1.0.0_amd64.tar.gz"]


def test_a_tool_the_scan_missed_is_installed_after_bash_says_it_is_missing(cache_server, tmp_path: Path) -> None:
    url, cat, _ = cache_server
    (tmp_path / "scratch").mkdir()
    inst = Installer(cat, url, "amd64", tmp_path / "scratch" / "tools")
    rc, out, _, report = run_sandbox('t=faketool; "$t" again', 20, url, scratch_root=str(tmp_path / "scratch"), installer=inst)
    assert (rc, out.strip()) == (0, "faketool ran again")
    assert report["installed"] == ["faketool 1.0.0"]


def test_a_tool_that_cannot_be_installed_falls_back_and_says_so(tmp_path: Path) -> None:
    cat = _cat(tmp_path)
    tries: list[str] = []

    def fetch(tool, arch, cache, dest):  # type: ignore[no-untyped-def]
        tries.append(tool.name)
        if tool.name == "faketool":
            raise RuntimeError("cache answered 502")
        return fetch_from_cache(tool, arch, cache, dest, download=lambda u: ALT)

    (tmp_path / "scratch").mkdir()
    inst = Installer(cat, "http://cache", "amd64", tmp_path / "scratch" / "tools", attempts=2, fetch=fetch)
    rc, out, _, report = run_sandbox("faketool x", 20, "http://cache", scratch_root=str(tmp_path / "scratch"), installer=inst)
    assert (rc, out.strip()) == (0, "alttool ran x")
    assert tries == ["faketool", "faketool", "alttool"]  # two tries, then the fallback
    assert report == {"installed": ["alttool 2.0.0"], "fallbacks": ["faketool → alttool 2.0.0"], "install_errors": ["faketool 1.0.0: cache answered 502"]}


def test_without_a_cache_nothing_is_installed(tmp_path: Path) -> None:
    rc, out, _, report = run_sandbox("echo plain", 10, "", scratch_root=str(tmp_path))
    assert (rc, out.strip(), report) == (0, "plain", {})


def test_only_sandbox_jobs_get_the_cache(tmp_path: Path) -> None:
    template = {"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "lab:{build}"}]}}}}
    kw = {"job_name": "seo-lab-x", "namespace": "jithendar", "command": "kustomize version", "capture": "none", "callback_url": "http://cb", "callback_token": "t", "deadline_s": 60, "ttl_s": 60}
    sandbox = build_lab_job(template, mode="sandbox", tool_cache_url="http://lab-tool-cache:8080", install_attempts=2, install_wait_s=1.5, **kw)
    env = {e["name"]: e["value"] for e in sandbox["spec"]["template"]["spec"]["containers"][0]["env"]}
    assert (env["LAB_TOOL_CACHE_URL"], env["LAB_INSTALL_ATTEMPTS"], env["LAB_INSTALL_WAIT_SECONDS"]) == ("http://lab-tool-cache:8080", "2", "1.5")
    ro = build_lab_job(template, mode="k3s-ro", tool_cache_url="http://lab-tool-cache:8080", **kw)
    assert "LAB_TOOL_CACHE_URL" not in {e["name"] for e in ro["spec"]["template"]["spec"]["containers"][0]["env"]}
    off = build_lab_job(template, mode="sandbox", **kw)
    assert "LAB_TOOL_CACHE_URL" not in {e["name"] for e in off["spec"]["template"]["spec"]["containers"][0]["env"]}


def test_the_settings_read_the_cache_and_install_tries() -> None:
    from app.config import load_settings

    s = load_settings({"SEO_LAB_TOOL_CACHE_URL": "http://lab-tool-cache:8080/", "SEO_LAB_INSTALL_ATTEMPTS": "3", "SEO_LAB_INSTALL_WAIT_SECONDS": "2"})
    assert (s.lab_tool_cache_url, s.lab_install_attempts, s.lab_install_wait_s) == ("http://lab-tool-cache:8080", 3, 2.0)
    d = load_settings({})
    assert (d.lab_tool_cache_url, d.lab_install_attempts, d.lab_install_wait_s) == ("", 1, 0.0)


def test_the_cache_prefetches_every_cache_tool_for_both_architectures(tmp_path: Path) -> None:
    calls: list[str] = []
    cache = ToolCache(_cat(tmp_path), tmp_path / "store", download=_downloads(calls, fail={"alttool_2.0.0_arm64"}))
    out = cache.prefetch()
    assert out["faketool 1.0.0 amd64"] == "download" and out["faketool 1.0.0 arm64"] == "download"
    assert out["alttool 2.0.0 amd64"] == "download" and out["alttool 2.0.0 arm64"].startswith("failed: could not download")
    assert cache.prefetch()["faketool 1.0.0 amd64"] == "cache"  # kept: a run never waits on the upstream download
    assert len(calls) == 5  # four tries, then only the one that failed is fetched again
