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
from app.execution.lab_tools import Catalogue, catalogue, commands_in, fetch_from_cache, install, install_tool, load
from app.lab_runner import Installer, run_sandbox
from app.tool_cache import Skipped, ToolCache, make_handler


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
        (('fallbacks = ["alttool"]', 'fallbacks = ["alttool"]\ncompat = "none"'), "compat must be drop-in or rewrite"),
        (('fallbacks = ["alttool"]', 'fallbacks = ["alttool"]\ncompat = "swap"'), "compat must be one of drop-in, rewrite, none"),
        (('fallbacks = ["alttool"]', 'compat = "rewrite"'), "compat = rewrite needs fallbacks"),
        (('fallbacks = ["alttool"]', 'fallbacks = ["alttool"]\nrewrite_args = { alttool = ["x"] }'), "rewrite_args is only for compat = rewrite"),
        (('fallbacks = ["alttool"]', 'fallbacks = ["alttool"]\ncompat = "rewrite"\nrewrite_args = { other = ["x"] }'), "rewrite_args maps a fallback"),
        (('fallbacks = ["alttool"]', 'fallbacks = ["alttool"]\ncompat = "rewrite"\nrewrite_args = { alttool = "x" }'), "rewrite_args maps a fallback"),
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


def test_a_rewrite_fallback_runs_with_its_own_name_and_args_and_says_so(tmp_path: Path) -> None:
    # D-257: compat = rewrite, e.g. `k3s kubectl` for kubectl: the fallback's name plus fixed arguments, then the line's own.
    p = tmp_path / "lab_tools.toml"
    _cat(tmp_path)
    p.write_text(p.read_text(encoding="utf-8").replace('fallbacks = ["alttool"]', 'fallbacks = ["alttool"]\ncompat = "rewrite"\nrewrite_args = { alttool = ["sub", "--flag=a b"] }', 1), encoding="utf-8")
    cat = load(p)
    assert cat.tool("faketool").rewrite_args == {"alttool": ("sub", "--flag=a b")}  # type: ignore[union-attr]

    def fetch(tool, arch, cache, dest):  # type: ignore[no-untyped-def]
        if tool.name == "faketool":
            raise RuntimeError("cache answered 502")
        return fetch_from_cache(tool, arch, cache, dest, download=lambda u: ALT)

    (tmp_path / "scratch").mkdir()
    inst = Installer(cat, "http://cache", "amd64", tmp_path / "scratch" / "tools", fetch=fetch)
    rc, out, _, report = run_sandbox("faketool x 'y z'", 20, "http://cache", scratch_root=str(tmp_path / "scratch"), installer=inst)
    assert (rc, out.strip()) == (0, "alttool ran sub --flag=a b x y z")
    assert report["fallbacks"] == ["faketool → alttool 2.0.0 (ran with alttool sub --flag=a b instead of faketool)"]


def test_a_rewrite_fallback_without_args_only_swaps_the_name(tmp_path: Path) -> None:
    from app.execution.lab_tools import use_fallback

    p = tmp_path / "lab_tools.toml"
    _cat(tmp_path)
    p.write_text(p.read_text(encoding="utf-8").replace('fallbacks = ["alttool"]', 'fallbacks = ["alttool"]\ncompat = "rewrite"', 1), encoding="utf-8")
    cat = load(p)
    dest = tmp_path / "tools"
    line = use_fallback(cat.tool("faketool"), cat.tool("alttool"), dest)  # type: ignore[arg-type]
    assert line == "faketool → alttool 2.0.0 (ran with alttool instead of faketool)"
    script = (dest / "faketool").read_text(encoding="utf-8")
    assert not (dest / "faketool").is_symlink() and f"exec {dest / 'alttool'} \"$@\"" in script


def test_without_a_cache_nothing_is_installed(tmp_path: Path) -> None:
    rc, out, _, report = run_sandbox("echo plain", 10, "", scratch_root=str(tmp_path))
    assert (rc, out.strip(), report) == (0, "plain", {})


def test_only_sandbox_jobs_get_the_cache(tmp_path: Path) -> None:
    template = {"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "lab:{build}"}]}}}}
    kw = {"job_name": "seo-lab-x", "namespace": "jithendar", "command": "kustomize version", "capture": "none", "callback_url": "http://cb", "callback_token": "t", "deadline_s": 60, "ttl_s": 60}
    sandbox = build_lab_job(template, mode="sandbox", tool_cache_url="http://lab-tool-cache:8080", install_attempts=2, install_wait_s=1.5, **kw)
    env = {e["name"]: e.get("value") for e in sandbox["spec"]["template"]["spec"]["containers"][0]["env"]}
    assert (env["LAB_TOOL_CACHE_URL"], env["LAB_INSTALL_ATTEMPTS"], env["LAB_INSTALL_WAIT_SECONDS"]) == ("http://lab-tool-cache:8080", "2", "1.5")
    ro = build_lab_job(template, mode="k3s-ro", tool_cache_url="http://lab-tool-cache:8080", **kw)
    assert "LAB_TOOL_CACHE_URL" not in {e["name"] for e in ro["spec"]["template"]["spec"]["containers"][0]["env"]}
    off = build_lab_job(template, mode="sandbox", **kw)
    assert "LAB_TOOL_CACHE_URL" not in {e["name"] for e in off["spec"]["template"]["spec"]["containers"][0]["env"]}


def test_sandbox_jobs_get_a_writable_homebrew_prefix() -> None:
    """D-263: bottles pour only into /home/linuxbrew/.linuxbrew; the root filesystem is read-only."""
    tmp = {"name": "tmp", "emptyDir": {"sizeLimit": "2Gi"}}
    template = {"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "lab:{build}", "volumeMounts": [{"name": "tmp", "mountPath": "/tmp"}]}], "volumes": [tmp]}}}}
    kw = {"job_name": "seo-lab-x", "namespace": "jithendar", "command": "brew install jq", "capture": "none", "callback_url": "http://cb", "callback_token": "t", "deadline_s": 60, "ttl_s": 60}
    pod = build_lab_job(template, mode="sandbox", **kw)["spec"]["template"]["spec"]
    assert {"name": "linuxbrew", "emptyDir": {"sizeLimit": "2Gi"}} in pod["volumes"]  # as large as the scratch folder
    assert {"name": "linuxbrew", "mountPath": "/home/linuxbrew"} in pod["containers"][0]["volumeMounts"]
    ro = build_lab_job(template, mode="k3s-ro", **kw)["spec"]["template"]["spec"]
    assert [v["name"] for v in ro["volumes"]] == ["tmp"]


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


# --- More tools, skipping a failing download, the cache unreachable (D-229) ----------------------------------------


def test_arch_names_fill_in_the_name_the_download_uses(tmp_path: Path) -> None:
    cat = _cat(tmp_path, extra='\n[tools.othertool]\nversion = "3.0.0"\ncheck = "othertool -v"\n'
               'url = "https://example.test/othertool_{version}_{arch}.tar.gz"\nmember = "dir-{arch}/othertool"\n'
               f'arch_names = {{ amd64 = "x86_64", arm64 = "aarch64" }}\nsha256 = {{ amd64 = "{SHA}", arm64 = "{SHA}" }}\ninstall = "cache"\n')
    t = cat.tool("othertool")
    assert t is not None
    assert (t.url_for("amd64"), t.member_for("arm64")) == ("https://example.test/othertool_3.0.0_x86_64.tar.gz", "dir-aarch64/othertool")
    assert cat.tool("faketool").url_for("arm64").endswith("_arm64.tar.gz")  # type: ignore[union-attr]
    p = tmp_path / "lab_tools.toml"
    p.write_text(p.read_text(encoding="utf-8").replace('amd64 = "x86_64", arm64', 'amd64 = "x86_64", s390x'), encoding="utf-8")
    with pytest.raises(ValueError, match="arch_names maps amd64 and arm64"):
        load(p)


def test_every_listed_tool_has_a_check_that_names_it_and_both_architectures() -> None:
    cat = catalogue()
    assert len(cat.cache_tools()) >= 40  # Groups B and E (D-229)
    for t in cat.tools:
        for arch in ("amd64", "arm64"):
            assert t.url_for(arch).startswith("https://") and "{" not in t.url_for(arch) + t.member_for(arch), t.name


def test_a_failing_download_is_skipped_until_the_skip_time_is_over(tmp_path: Path) -> None:
    now = [100.0]
    calls: list[str] = []
    fail = {"faketool_1.0.0_amd64"}
    cache = ToolCache(_cat(tmp_path), tmp_path / "store", download=_downloads(calls, fail=fail), skip_s=60, clock=lambda: now[0])
    tool = cache.lookup("faketool", "1.0.0", "amd64")
    with pytest.raises(RuntimeError, match="could not download"):
        cache.get(tool, "amd64")  # type: ignore[arg-type]
    now[0] += 30
    with pytest.raises(Skipped, match="skipped for 31s more: could not download"):
        cache.get(tool, "amd64")  # type: ignore[arg-type]
    assert len(calls) == 1 and list(cache.skipped()) == ["faketool/1.0.0/amd64"]
    assert cache.get(cache.lookup("faketool", "1.0.0", "arm64"), "arm64")[1] == "download"  # type: ignore[arg-type]  # only that file
    now[0] += 31
    fail.clear()  # upstream is back: the next request is the health check
    assert cache.get(tool, "amd64") == (FAKE, "download")  # type: ignore[arg-type]
    assert cache.skipped() == {}


def test_with_no_skip_time_a_failing_download_is_tried_every_time(tmp_path: Path) -> None:
    calls: list[str] = []
    cache = ToolCache(_cat(tmp_path), tmp_path / "store", download=_downloads(calls, fail={"faketool"}))
    tool = cache.lookup("faketool", "1.0.0", "amd64")
    for _ in range(3):
        with pytest.raises(RuntimeError, match="could not download"):
            cache.get(tool, "amd64")  # type: ignore[arg-type]
    assert len(calls) == 3 and cache.skipped() == {}


def test_a_skipped_tool_goes_straight_to_its_fallback_without_retries(tmp_path: Path) -> None:
    calls: list[str] = []
    cat = _cat(tmp_path)
    cache = ToolCache(cat, tmp_path / "store", download=_downloads(calls, fail={"faketool"}), skip_s=600)
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(cache))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        with pytest.raises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(f"{url}/tools/faketool/1.0.0/amd64")  # noqa: S310 - a local test server
        assert e.value.code == 502  # the first failure is a real try
        with pytest.raises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(f"{url}/tools/faketool/1.0.0/amd64")  # noqa: S310 - a local test server
        assert e.value.code == 503 and e.value.headers["X-Lab-Tool-Cache"] == "skipped"  # marks the cache's own skip
        with urllib.request.urlopen(f"{url}/skipped") as r:  # noqa: S310 - a local test server
            assert "faketool/1.0.0/amd64" in r.read().decode()
        (tmp_path / "scratch").mkdir()
        inst = Installer(cat, url, "amd64", tmp_path / "scratch" / "tools", attempts=3)
        rc, out, _, report = run_sandbox("faketool x", 20, url, scratch_root=str(tmp_path / "scratch"), installer=inst)
        assert (rc, out.strip()) == (0, "alttool ran x")
        assert report["fallbacks"] == ["faketool → alttool 2.0.0"]
        assert report["install_errors"][0].startswith("faketool 1.0.0: skipped by the tool cache: faketool 1.0.0 (amd64) is skipped")
        assert [c for c in calls if "faketool" in c] == ["https://example.test/faketool_1.0.0_amd64.tar.gz"]  # no retries upstream
    finally:
        server.shutdown()


def test_the_caches_own_503_counts_as_skipped(tmp_path: Path) -> None:
    from app.execution.lab_tools import CacheSkipped

    cat = _cat(tmp_path)
    cache = ToolCache(cat, tmp_path / "store", download=_downloads([], fail={"faketool"}), skip_s=600)
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(cache))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_address[1]}"
    tool = cat.tool("faketool")
    try:
        with pytest.raises(urllib.error.HTTPError):
            fetch_from_cache(tool, "amd64", url, tmp_path / "tools")  # type: ignore[arg-type]  # the first failure: a 502
        with pytest.raises(CacheSkipped, match="is skipped"):
            fetch_from_cache(tool, "amd64", url, tmp_path / "tools")  # type: ignore[arg-type]
    finally:
        server.shutdown()


def test_a_mesh_503_is_retried_not_counted_as_skipped(tmp_path: Path) -> None:
    from http.server import BaseHTTPRequestHandler

    hits: list[str] = []

    class Mesh(BaseHTTPRequestHandler):  # the mesh while the cache pod is replaced, then the cache again
        def log_message(self, *a: object) -> None:
            return

        def do_GET(self) -> None:
            hits.append(self.path)
            body = b"no healthy upstream" if len(hits) < 3 else FAKE
            self.send_response(503 if len(hits) < 3 else 200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Mesh)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        inst = Installer(_cat(tmp_path), url, "amd64", tmp_path / "tools", attempts=3)
        assert inst.need(["faketool"]) == ["faketool"]
        assert len(hits) == 3 and inst.installed == ["faketool 1.0.0"] and inst.fallbacks == [] and inst.errors == []
    finally:
        server.shutdown()


def test_with_the_cache_unreachable_the_run_still_runs_and_says_what_failed(tmp_path: Path) -> None:
    import socket

    with socket.socket() as s:  # a port nothing listens on: the cache is down or blocked
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    (tmp_path / "scratch").mkdir()
    inst = Installer(_cat(tmp_path), url, "amd64", tmp_path / "scratch" / "tools", attempts=2)
    rc, _, err, report = run_sandbox("faketool x", 20, url, scratch_root=str(tmp_path / "scratch"), installer=inst)
    assert rc == 127 and "faketool" in err  # the command still ran: bash says the tool is missing
    assert report["installed"] == [] and report["fallbacks"] == []
    assert [e.split(":")[0] for e in report["install_errors"]] == ["faketool 1.0.0", "alttool 2.0.0"]


# --- Folder runtimes: JDK, Python, Zig… (D-234, KAN-101) ------------------------------------------------------------


def _runtime(kind: str, files: dict[str, str]) -> bytes:
    buf = io.BytesIO()
    if kind == "zip":
        import zipfile

        with zipfile.ZipFile(buf, "w") as z:
            for name, script in files.items():
                info = zipfile.ZipInfo(name)
                info.external_attr = 0o755 << 16
                z.writestr(info, f"#!/bin/sh\n{script}\n")
        return buf.getvalue()
    with tarfile.open(fileobj=buf, mode="w:xz" if kind == "xz" else "w:gz") as tf:
        for name, script in files.items():
            data = f"#!/bin/sh\n{script}\n".encode()
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(data), 0o755
            tf.addfile(info, io.BytesIO(data))
    return buf.getvalue()


@pytest.mark.parametrize("kind", ["tgz", "xz", "zip"])
def test_a_folder_runtime_is_unpacked_and_each_command_runs(tmp_path: Path, kind: str) -> None:
    ext = {"tgz": "tar.gz", "xz": "tar.xz", "zip": "zip"}[kind]
    rt = _runtime(kind, {"rt-1.0/bin/rtc": 'echo rtc ran "$@"; tail -n1 "$(dirname "$(readlink -f "$0")")/../lib/data"', "rt-1.0/bin/rtrun": "echo rtrun ran", "rt-1.0/lib/data": "lib data"})
    sha = hashlib.sha256(rt).hexdigest()
    cat = _cat(tmp_path, extra=f'\n[tools.rtrun]\nversion = "1.0"\ncheck = "rtrun"\nurl = "https://example.test/rt-{{version}}-{{arch}}.{ext}"\n'
               f'bin = ["rt-{{version}}/bin/rtrun", "rt-{{version}}/bin/rtc"]\nsha256 = {{ amd64 = "{sha}", arm64 = "{sha}" }}\ninstall = "cache"\n')
    tool = cat.tool("rtc")  # any of its commands finds the runtime
    assert tool is not None and tool.name == "rtrun" and tool.provides == ("rtrun", "rtc")
    (tmp_path / "scratch").mkdir()
    inst = Installer(cat, "http://cache", "amd64", tmp_path / "scratch" / "tools",
                     fetch=lambda t, a, c, d: fetch_from_cache(t, a, c, d, download=lambda u: rt))
    rc, out, err, report = run_sandbox("rtc x && rtrun", 20, "http://cache", scratch_root=str(tmp_path / "scratch"), installer=inst)
    assert (rc, err) == (0, "") and out.split("\n")[:3] == ["rtc ran x", "lib data", "rtrun ran"]
    assert report["installed"] == ["rtrun 1.0"]  # once, though two of its commands ran


def test_a_folder_runtime_refuses_paths_that_leave_its_folder(tmp_path: Path) -> None:
    from app.execution.lab_tools import _unpack

    bad = tmp_path / "bad.tar.gz"
    bad.write_bytes(_runtime("tgz", {"../escape": "x"}))
    with pytest.raises(tarfile.OutsideDestinationError):  # tar's "data" filter refuses it
        _unpack(bad, "https://e.test/bad.tar.gz", tmp_path / "root")
    assert not (tmp_path / "escape").exists()


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ('bin = ["rt/bin/rtrun"]\nmember = "x"', "give member .one binary. or bin"),
        ('bin = ["rt/bin/other"]', "bin must include the rtrun command itself"),
        ('bin = ["/etc/passwd"]', "bin must be a list of paths inside the archive"),
        ('bin = ["rt/bin/rtrun"]\ninstall = "image"', "installed from the cache only"),
    ],
)
def test_a_wrong_folder_runtime_is_refused(tmp_path: Path, change: str, message: str) -> None:
    p = tmp_path / "lab_tools.toml"
    install = "" if "install" in change else 'install = "cache"\n'
    p.write_text(f'base_commands = []\n[tools.rtrun]\nversion = "1"\ncheck = "rtrun"\nurl = "https://e.test/rt-{{arch}}.tar.gz"\n{change}\n'
                 f'sha256 = {{ amd64 = "{SHA}", arm64 = "{SHA}" }}\n{install}', encoding="utf-8")
    with pytest.raises(ValueError, match=message):
        load(p)


# --- Streaming: a tool is never held whole in memory ---------------------------------------------------------------


class _Chunky(io.RawIOBase):
    """A fake HTTP response of `size` bytes that refuses any read bigger than 1 MiB (or an unbounded read())."""

    def __init__(self, size: int):
        self.left, self.status, self.biggest = size, 200, 0

    def read(self, n: int = -1) -> bytes:  # type: ignore[override]
        assert 0 < n <= (1 << 20), f"read({n}) would load the file whole"
        self.biggest = max(self.biggest, n)
        k = min(n, self.left)
        self.left -= k
        return b"x" * k

    def __enter__(self):  # type: ignore[no-untyped-def]
        return self

    def __exit__(self, *a: object) -> None:
        return None


def test_downloads_are_streamed_to_disk_in_pieces(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import app.execution.lab_tools as lt

    size = 5 * (1 << 20) + 7
    body = b"x" * size
    sha = hashlib.sha256(body).hexdigest()
    del body
    cat = _cat(tmp_path, extra=f'\n[tools.bigtool]\nversion = "1.0.0"\ncheck = "bigtool --version"\nurl = "https://example.test/bigtool_{{version}}_{{arch}}"\nsha256 = {{ amd64 = "{sha}", arm64 = "{sha}" }}\ninstall = "cache"\n')
    responses: list[_Chunky] = []

    def fake_open(url, attempt):  # type: ignore[no-untyped-def]
        responses.append(_Chunky(size))
        return responses[-1]

    monkeypatch.setattr(lt, "_open", fake_open)
    tool = cat.tool("bigtool")
    assert tool is not None
    assert install_tool(tool, "amd64", tmp_path / "bin").stat().st_size == size  # the CI check's path
    cache = ToolCache(cat, tmp_path / "store")  # no `download`: the cache streams too
    path, source = cache.get_path(tool, "arm64")
    assert (source, path.stat().st_size) == ("download", size)
    assert len(responses) == 2 and all(r.biggest == 1 << 20 for r in responses)


def test_the_cache_counts_what_it_serves_for_prometheus(cache_server) -> None:
    url, _, _ = cache_server
    with urllib.request.urlopen(f"{url}/tools/faketool/1.0.0/amd64") as r:  # noqa: S310 - a local test server
        r.read()
    with urllib.request.urlopen(f"{url}/tools/faketool/1.0.0/amd64") as r:  # noqa: S310 - a local test server
        r.read()
    with pytest.raises(urllib.error.HTTPError):
        urllib.request.urlopen(f"{url}/tools/made-up-tool/1/amd64")  # noqa: S310 - a local test server
    with urllib.request.urlopen(f"{url}/metrics") as r:  # noqa: S310 - a local test server
        text = r.read().decode()
        assert r.headers["Content-Type"].startswith("text/plain; version=0.0.4")
    assert '# TYPE lab_tool_cache_events_total counter' in text
    assert 'lab_tool_cache_events_total{event="tool_cache_served",tool="faketool",source="download"}' in text
    assert 'lab_tool_cache_events_total{event="tool_cache_served",tool="faketool",source="cache"}' in text
    assert 'lab_tool_cache_events_total{event="tool_cache_refused",tool="",source=""}' in text
    assert "made-up-tool" not in text and "lab_tool_cache_skipped_files 0" in text


PROXY_VARS = ("https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY")


def _no_proxy(monkeypatch: pytest.MonkeyPatch) -> None:
    """urllib reads the proxy from the environment: a developer or CI shell with HTTPS_PROXY set must not change
    which connect path a test exercises (it did: this test failed on any machine behind a proxy)."""
    for name in PROXY_VARS:
        monkeypatch.delenv(name, raising=False)


def test_each_download_try_goes_to_the_next_address_with_a_short_handshake_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    import socket

    import app.execution.lab_tools as lt

    _no_proxy(monkeypatch)
    addrs = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443)) for ip in ("192.0.2.1", "192.0.2.2", "192.0.2.1")]
    tries: list[tuple[str, float]] = []

    def fake_connect(address, timeout=None):  # type: ignore[no-untyped-def]
        tries.append((address[0], timeout))
        raise TimeoutError("handshake stalled")

    monkeypatch.setattr(lt.socket, "getaddrinfo", lambda *a, **k: addrs)
    monkeypatch.setattr(lt.socket, "create_connection", fake_connect)
    monkeypatch.setattr(lt.time, "sleep", lambda s: None)
    monkeypatch.setattr(lt, "CONNECT_TIMEOUT_S", 15.0)
    with pytest.raises(RuntimeError, match="after 3 attempts"):
        lt._download_to("https://cdn.example.test/tool.tgz", io.BytesIO(), attempts=3)
    assert [ip for ip, _ in tries] == ["192.0.2.1", "192.0.2.2", "192.0.2.1"]  # duplicates dropped, then round robin
    assert all(t == 15.0 for _, t in tries)


def test_through_a_proxy_every_try_goes_to_the_proxy_and_the_address_rotation_is_skipped(monkeypatch: pytest.MonkeyPatch) -> None:
    import app.execution.lab_tools as lt

    _no_proxy(monkeypatch)
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.example.test:3128")
    tries: list[tuple[str, int]] = []

    def fake_connect(address, timeout=None, source_address=None):  # type: ignore[no-untyped-def]
        tries.append((address[0], address[1]))
        raise TimeoutError("proxy stalled")

    def no_lookup(*a, **k):  # type: ignore[no-untyped-def]
        raise AssertionError("the proxy resolves the host, so the Lab must not")

    monkeypatch.setattr(lt.socket, "getaddrinfo", no_lookup)
    monkeypatch.setattr(lt.socket, "create_connection", fake_connect)
    monkeypatch.setattr(lt.time, "sleep", lambda s: None)
    with pytest.raises(RuntimeError, match="after 2 attempts"):
        lt._download_to("https://cdn.example.test/tool.tgz", io.BytesIO(), attempts=2)
    assert tries == [("proxy.example.test", 3128)] * 2


def test_a_download_retries_up_to_the_attempts_setting_with_a_short_pause(monkeypatch: pytest.MonkeyPatch) -> None:
    import app.execution.lab_tools as lt

    seen: list[int] = []
    pauses: list[float] = []

    def fake_open(url, attempt):  # type: ignore[no-untyped-def]
        seen.append(attempt)
        if attempt < 4:
            raise TimeoutError("handshake stalled")
        return io.BytesIO(b"tool")

    monkeypatch.setattr(lt, "_open", fake_open)
    monkeypatch.setattr(lt.time, "sleep", pauses.append)
    monkeypatch.setattr(lt, "ATTEMPTS", 6)
    out = io.BytesIO()
    assert lt._download_to("https://cdn.example.test/tool", out) == hashlib.sha256(b"tool").hexdigest()
    assert (seen, out.getvalue(), pauses) == ([0, 1, 2, 3, 4], b"tool", [1, 2, 3, 4])
