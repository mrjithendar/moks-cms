"""Package mirrors in the tool cache and package installs in a lab run (D-235, KAN-94)."""

from __future__ import annotations

import hashlib
import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from app.lab_packages import Packages, imports_in, load_npm_tools, load_set_commands, load_sets, mirror_env, missing_modules, set_for
from app.tool_mirrors import Mirrors, lock_names

ROOT = Path(__file__).resolve().parents[1]
SETS = ROOT / "lab" / "sets"


def _mirrors(tmp_path: Path, pages: dict[str, bytes], enabled=("pypi", "npm", "terraform", "brew"), fail: bool = False) -> tuple[Mirrors, list[str]]:
    calls: list[str] = []
    (tmp_path / "sets").mkdir(parents=True, exist_ok=True)
    (tmp_path / "sets" / "data.txt").write_text("pandas==2.0.0 \\\n    --hash=sha256:" + "a" * 64 + "\n", encoding="utf-8")

    def get(url: str, headers: dict[str, str] | None = None) -> bytes:
        calls.append(url)
        if fail:
            raise OSError("site down")
        return pages[url]

    return Mirrors(tmp_path / "store", frozenset(enabled), tmp_path / "sets", get=get), calls


def _body(r: tuple) -> bytes:
    return r[1].read_bytes() if isinstance(r[1], Path) else r[1]


def test_every_set_has_a_lock_with_hashes_and_its_modules_are_listed() -> None:
    raw = (ROOT / "lab" / "python-sets.toml").read_text(encoding="utf-8")
    for name in ("boto3", "gcp", "azure-sdk", "cloud-apis", "devops", "data", "ai", "web", "security"):
        assert f"[sets.{name}]" in raw
        lock = (SETS / f"{name}.txt").read_text(encoding="utf-8")
        assert "--hash=sha256:" in lock and (SETS / f"{name}.in").is_file()
    assert "scapy" not in lock_names(SETS) and "impacket" not in lock_names(SETS)  # left out by owner decision (KAN-91)
    assert {"boto3", "pandas", "anthropic", "cryptography"} <= lock_names(SETS)
    assert not (SETS / "cloud.txt").exists()  # split per provider (D-258)


def test_each_cloud_sdk_import_installs_only_its_own_set(tmp_path: Path) -> None:
    (tmp_path / "python-sets.toml").write_bytes((ROOT / "lab" / "python-sets.toml").read_bytes())  # laid out as in the image
    for lock in SETS.glob("*.txt"):
        (tmp_path / lock.name).write_bytes(lock.read_bytes())
    sets = load_sets(tmp_path)
    want = {"boto3": "boto3", "botocore": "boto3", "google.cloud.storage": "gcp", "google.cloud.compute_v1": "gcp", "google.cloud": "gcp",
            "azure.identity": "azure-sdk", "azure.mgmt.compute": "azure-sdk", "azure.storage.blob": "azure-sdk", "oci": "oci",
            "hcloud": "cloud-apis", "cloudflare": "cloud-apis", "libcloud": "cloud-apis"}
    assert {m: set_for(m, sets) for m in want} == want
    names = {s: set(re.findall(r"(?m)^([a-z0-9][a-z0-9._-]*)==", (SETS / f"{s}.txt").read_text(encoding="utf-8"))) for s in ("boto3", "gcp", "azure-sdk", "cloud-apis", "oci")}
    assert "google-cloud-storage" not in names["boto3"] and "boto3" not in names["gcp"] and "oci" in names["oci"]
    assert "boto3" not in names["azure-sdk"] | names["cloud-apis"] and {"hcloud", "cloudflare", "apache-libcloud"} <= names["cloud-apis"]


def test_a_mirror_is_off_until_named(tmp_path: Path) -> None:
    m, calls = _mirrors(tmp_path, {}, enabled=())
    status, body, _, _ = m.serve("/pypi/simple/pandas/", "cache:8080")
    assert status == 404 and b"mirror is off" in body and calls == []
    assert m.handles("/pypi/simple/pandas/") and not m.handles("/tools/x/1/amd64") and not m.handles("/healthz")


def test_pypi_serves_only_locked_packages_with_links_through_the_cache(tmp_path: Path) -> None:
    page = b'<a href="https://files.pythonhosted.org/packages/ab/cd/' + b"e" * 60 + b'/pandas-2.0.0-cp312-none-any.whl">x</a>'
    m, calls = _mirrors(tmp_path, {"https://pypi.org/simple/pandas/": page})
    status, body, _, extra = m.serve("/pypi/simple/Pandas/", "cache")
    assert status == 200 and b'href="/pypi/files/packages/ab/cd/' in body and extra["X-Cache"] == "download"
    assert m.serve("/pypi/simple/requests-evil/", "cache")[0] == 404
    assert m.serve(f"/pypi/files/packages/ab/cd/{'e' * 60}/evil-1.0-py3-none-any.whl", "cache")[0] == 404
    assert len(calls) == 1


def test_a_page_is_served_from_its_backup_copy_when_the_site_is_down(tmp_path: Path) -> None:
    m, _ = _mirrors(tmp_path, {"https://pypi.org/simple/pandas/": b"page"})
    assert m.serve("/pypi/simple/pandas/", "cache")[1] == b"page"
    down, _ = _mirrors(tmp_path, {}, fail=True)
    status, body, _, extra = down.serve("/pypi/simple/pandas/", "cache")
    assert (status, body, extra["X-Cache"]) == (200, b"page", "stale")


def test_npm_documents_point_tarballs_at_the_cache(tmp_path: Path) -> None:
    doc = json.dumps({"dist": {"tarball": "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz"}}).encode()
    m, _ = _mirrors(tmp_path, {"https://registry.npmjs.org/left-pad": doc, "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz": b"tgz"})
    assert b"http://lab-tool-cache:8080/npm/left-pad/-/left-pad-1.3.0.tgz" in m.serve("/npm/left-pad", "lab-tool-cache:8080")[1]
    first = m.serve("/npm/left-pad/-/left-pad-1.3.0.tgz", "c")
    assert _body(first) == b"tgz" and first[3] == {"X-Cache": "download", "X-Sha256": hashlib.sha256(b"tgz").hexdigest()}
    assert isinstance(first[1], Path)  # files are kept on disk and sent from there, never whole in memory (D-240)
    assert m.serve("/npm/left-pad/-/left-pad-1.3.0.tgz", "c")[3]["X-Cache"] == "cache"


def test_provider_zips_are_refused_unless_the_registry_sha256_matches(tmp_path: Path) -> None:
    zip_ = b"provider-zip"
    meta = "https://registry.terraform.io/v1/providers/hashicorp/null/3.2.4/download/linux/arm64"
    good = {meta: json.dumps({"download_url": "https://releases.hashicorp.com/n.zip", "shasum": hashlib.sha256(zip_).hexdigest()}).encode(), "https://releases.hashicorp.com/n.zip": zip_}
    m, _ = _mirrors(tmp_path, good)
    r = m.serve("/terraform/registry.terraform.io/hashicorp/null/3.2.4/linux_arm64.zip", "c")
    assert (r[0], _body(r)) == (200, zip_)
    bad = {**good, meta: json.dumps({"download_url": "https://releases.hashicorp.com/n.zip", "shasum": "0" * 64}).encode()}
    m2, _ = _mirrors(tmp_path / "b", bad)
    assert m2.serve("/terraform/registry.terraform.io/hashicorp/null/3.2.4/linux_arm64.zip", "c")[0] == 502
    assert not list((tmp_path / "b" / "store").rglob("*.zip")) and not list((tmp_path / "b" / "store").rglob(".part-*"))  # a bad file is not kept
    assert m.serve("/terraform/evil.example/hashicorp/null/versions", "c")[0] == 404


def test_brew_serves_the_signed_package_list_then_only_bottles_it_names(tmp_path: Path) -> None:
    """D-263: brew 7 reads internal/packages.<tag>.jws.json, then fetches bottles and manifests through the mirror as an
    OCI proxy of ghcr.io. A sha256 the kept list does not name is refused; a file with another sha256 is not kept."""
    bottle, manifest, dep = b"jq bottle", b'{"manifest": 1}', b"openssl bottle"
    sha, msha, dsha = (hashlib.sha256(b).hexdigest() for b in (bottle, manifest, dep))
    ysha = hashlib.sha256(b"yq bottle").hexdigest()
    payload = json.dumps({"formulae": {"jq": {"bottle_checksum": sha, "bottle_manifest_checksum": msha}, "openssl@3": {"bottle_checksum": dsha}, "yq": {"bottle_checksum": ysha}}})
    packages = json.dumps({"payload": payload, "signatures": []}).encode()
    ghcr = "https://ghcr.io/v2/homebrew/core/"
    pages = {
        "https://formulae.brew.sh/api/internal/packages.x86_64_linux.jws.json": packages,
        f"{ghcr}jq/blobs/sha256:{sha}": bottle,
        f"{ghcr}jq/manifests/sha256:{msha}": manifest,
        f"{ghcr}openssl/3/blobs/sha256:{dsha}": dep,
        f"{ghcr}yq/blobs/sha256:{ysha}": b"not the bottle",
    }
    m, calls = _mirrors(tmp_path, pages)
    assert m.serve(f"/brew/v2/homebrew/core/jq/blobs/sha256:{sha}", "c")[0] == 404  # no package list kept yet
    r = m.serve("/brew/api/internal/packages.x86_64_linux.jws.json", "c")
    assert (r[0], _body(r)) == (200, packages)  # unchanged: brew checks Homebrew's signature itself
    r = m.serve(f"/brew/v2/homebrew/core/jq/blobs/sha256:{sha}", "c")
    assert (r[0], _body(r)) == (200, bottle)
    r = m.serve(f"/brew/v2/homebrew/core/jq/manifests/sha256%3A{msha}", "c")
    assert (r[0], _body(r), r[2]) == (200, manifest, "application/vnd.oci.image.manifest.v1+json")
    assert _body(m.serve(f"/brew/v2/homebrew/core/openssl/3/blobs/sha256:{dsha}", "c")) == dep  # openssl@3's image
    assert m.serve(f"/brew/v2/homebrew/core/jq/blobs/sha256:{'1' * 64}", "c")[0] == 404
    assert m.serve("/brew/v2/homebrew/core/jq/manifests/1.8.2", "c")[0] == 404  # tags move: digests only
    assert m.serve("/brew/v2/homebrew/core/../../x/blobs/sha256:" + sha, "c")[0] == 404
    n = len(calls)
    assert _body(m.serve(f"/brew/v2/homebrew/core/jq/blobs/sha256:{sha}", "c")) == bottle and len(calls) == n  # kept
    assert m.serve(f"/brew/v2/homebrew/core/yq/blobs/sha256:{ysha}", "c")[0] == 502  # a listed sha256, another file
    assert not (tmp_path / "store" / "mirrors" / "brew" / "blobs" / ysha).exists()


def test_one_bottle_with_upstream_blocked_then_working_then_kept(tmp_path: Path) -> None:
    """KAN-94: one bottle with the cache's upstream blocked fails cleanly (nothing kept), works once the upstream is
    back, and is then served from the cache (and its package list from the kept copy) with the upstream blocked again."""
    bottle = b"jq bottle"
    sha = hashlib.sha256(bottle).hexdigest()
    packages = json.dumps({"payload": json.dumps({"formulae": {"jq": {"bottle_checksum": sha}}}), "signatures": []}).encode()
    pages = {
        "https://formulae.brew.sh/api/internal/packages.x86_64_linux.jws.json": packages,
        f"https://ghcr.io/v2/homebrew/core/jq/blobs/sha256:{sha}": bottle,
    }
    lst, blob = "/brew/api/internal/packages.x86_64_linux.jws.json", f"/brew/v2/homebrew/core/jq/blobs/sha256:{sha}"
    blocked, _ = _mirrors(tmp_path, pages, fail=True)
    assert blocked.serve(lst, "c")[0] >= 500 and blocked.serve(blob, "c")[0] in (404, 502)  # no list, no bottle yet
    assert not list((tmp_path / "store").rglob(sha))  # nothing half-kept
    working, calls = _mirrors(tmp_path, pages)
    assert _body(working.serve(lst, "c")) == packages and _body(working.serve(blob, "c")) == bottle
    assert len(calls) == 2
    blocked, calls = _mirrors(tmp_path, pages, fail=True)
    r = blocked.serve(lst, "c")
    assert (r[0], _body(r), r[3]["X-Cache"]) == (200, packages, "stale")  # the kept list
    r = blocked.serve(blob, "c")
    assert (r[0], _body(r)) == (200, bottle)  # the kept bottle
    assert not [c for c in calls if "ghcr.io" in c]  # a kept bottle never goes upstream


def test_the_runner_finds_imports_and_sets() -> None:
    sets = {"data": ("pandas", "numpy"), "boto3": ("boto3",), "gcp": ("google.cloud.storage",)}
    assert imports_in("python3 -c 'import pandas as pd; from google.cloud import storage'") == ["pandas", "google.cloud"]
    assert [set_for(m, sets) for m in ("pandas.io", "google.cloud", "boto3", "flask")] == ["data", "gcp", "boto3", None]
    assert missing_modules("ModuleNotFoundError: No module named 'numpy'") == ["numpy"]


def test_mirror_env_points_pip_npm_and_terraform_at_the_cache(tmp_path: Path) -> None:
    env = mirror_env("http://cache:8080/", tmp_path)
    assert env["PIP_INDEX_URL"] == "http://cache:8080/pypi/simple/" and env["NPM_CONFIG_REGISTRY"] == "http://cache:8080/npm/"
    assert env["PIP_TRUSTED_HOST"] == "cache"  # pip ignores a plain-HTTP index otherwise
    assert f'path = "{tmp_path / "tf-mirror"}"' in Path(env["TF_CLI_CONFIG_FILE"]).read_text(encoding="utf-8")
    # D-263: Homebrew's package list and bottles only through the cache, never ghcr.io; its files in the scratch folder
    assert (env["HOMEBREW_API_DOMAIN"], env["HOMEBREW_ARTIFACT_DOMAIN"], env["HOMEBREW_ARTIFACT_DOMAIN_NO_FALLBACK"]) == ("http://cache:8080/brew/api", "http://cache:8080/brew", "1")
    assert all(Path(env[k]).is_dir() and Path(env[k]).is_relative_to(tmp_path) for k in ("HOMEBREW_CACHE", "HOMEBREW_TEMP", "HOMEBREW_LOGS"))


def test_a_set_installs_with_require_hashes_from_the_cache(tmp_path: Path) -> None:
    sets = tmp_path / "sets"
    sets.mkdir()
    (sets / "python-sets.toml").write_text('[sets.data]\nmodules = ["pandas"]\n', encoding="utf-8")
    (sets / "data.txt").write_text("pandas==2\n", encoding="utf-8")
    log = tmp_path / "argv"
    py = tmp_path / "py"
    py.write_text(f'#!/bin/sh\necho "$@" > {log}\n', encoding="utf-8")
    py.chmod(0o755)
    p = Packages("http://cache:8080", "amd64", tmp_path / "scratch", sets_dir=sets, python=str(py))
    assert p.need_modules(["pandas.io", "pandas"]) is True and p.need_modules(["flask"]) is False
    argv = log.read_text(encoding="utf-8")
    assert "--require-hashes --only-binary=:all:" in argv and "--index-url http://cache:8080/pypi/simple/" in argv
    assert "--trusted-host cache " in argv  # the cache is HTTP in the cluster; the lock's hashes still guard every file
    assert p.installed == ["python set data"] and p.python_paths == [str(tmp_path / "scratch" / "venvs" / "data")]


def test_init_that_cannot_get_a_provider_fetches_the_newest_one(tmp_path: Path) -> None:
    versions = {"versions": [{"version": "3.2.4", "platforms": [{"os": "linux", "arch": "amd64"}]}, {"version": "3.10.0", "platforms": [{"os": "linux", "arch": "amd64"}]}, {"version": "4.0.0-beta", "platforms": []}]}

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a: object) -> None:
            return

        def do_GET(self) -> None:
            body = json.dumps(versions).encode() if self.path.endswith("/versions") else b"zip:" + self.path.encode()
            self.send_response(200)
            self.end_headers()
            self.wfile.write(body)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        p = Packages(f"http://127.0.0.1:{srv.server_address[1]}", "amd64", tmp_path)
        err = "Error: Failed to query available provider packages\nCould not retrieve the list of available versions for provider hashicorp/null"
        assert p.need_providers("echo x", err) is False
        assert p.need_providers("terraform init -input=false", err) is True
        zip_ = tmp_path / "tf-mirror" / "registry.terraform.io" / "hashicorp" / "null" / "terraform-provider-null_3.10.0_linux_amd64.zip"
        assert zip_.read_bytes().startswith(b"zip:/terraform/registry.terraform.io/hashicorp/null/3.10.0/linux_amd64.zip")
        assert p.installed == ["provider registry.terraform.io/hashicorp/null 3.10.0"]
    finally:
        srv.shutdown()


def test_wrapped_init_error_and_an_exact_pin_fetch_the_pinned_provider(tmp_path: Path) -> None:
    versions = {"versions": [{"version": v, "platforms": [{"os": "linux", "arch": "amd64"}]} for v in ("3.7.2", "3.8.0")]}

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a: object) -> None:
            return

        def do_GET(self) -> None:
            body = json.dumps(versions).encode() if self.path.endswith("/versions") else b"zip:" + self.path.encode()
            self.send_response(200)
            self.end_headers()
            self.wfile.write(body)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        p = Packages(f"http://127.0.0.1:{srv.server_address[1]}", "amd64", tmp_path)
        # As a live `terraform init` printed it (2026-12-14): stdout names the pin, stderr wraps "provider" onto its own line.
        out = '- Finding hashicorp/random versions matching "3.7.2"...\n'
        err = "Error: Failed to query available provider packages\n\nCould not retrieve the list of available versions for provider\nhashicorp/random: cannot search /tmp/tf-mirror"
        assert p.need_providers("cd tf && terraform init -input=false -no-color", out + "\n" + err) is True
        assert p.installed == ["provider registry.terraform.io/hashicorp/random 3.7.2"]
    finally:
        srv.shutdown()


def test_command_line_tools_come_from_locked_sets_and_npm_folders(tmp_path: Path) -> None:
    (tmp_path / "python-sets.toml").write_bytes((ROOT / "lab" / "python-sets.toml").read_bytes())  # laid out as in the image
    for lock in SETS.glob("*.txt"):
        (tmp_path / lock.name).write_bytes(lock.read_bytes())
    cmds = load_set_commands(tmp_path)
    assert {cmds[c] for c in ("aws", "sam", "az", "oci", "linode-cli", "pre-commit", "llm", "hf", "aider", "ansible", "ansible-lint")} == {
        "aws", "sam", "azure", "oci", "linode", "precommit", "llm", "hf", "aider", "devops"}
    npm_dir = ROOT / "lab" / "npm"
    tools = load_npm_tools(npm_dir)
    assert {c: tools[c] for c in ("cdk", "wrangler", "vercel", "netlify", "heroku", "neonctl", "gemini", "codex", "mcp-inspector")} == {
        "cdk": "cdk", "wrangler": "wrangler", "vercel": "vercel", "netlify": "netlify", "heroku": "heroku", "neonctl": "neonctl",
        "gemini": "gemini", "codex": "codex", "mcp-inspector": "mcp-inspector"}
    for tool in set(tools.values()):
        lock = json.loads((npm_dir / tool / "package-lock.json").read_text(encoding="utf-8"))
        for path, pkg in lock["packages"].items():
            assert not path or pkg.get("link") or pkg.get("inBundle") or pkg.get("integrity", "").startswith("sha512-"), (tool, path)


def test_a_command_installs_its_set_or_npm_tool_once(tmp_path: Path) -> None:
    sets = tmp_path / "sets"
    sets.mkdir()
    (sets / "python-sets.toml").write_text('[sets.aws]\nmodules = []\ncommands = ["aws"]\n[sets.nolock]\nmodules = []\ncommands = ["x"]\n', encoding="utf-8")
    (sets / "aws.txt").write_text("awscli==1\n", encoding="utf-8")
    npm_dir = tmp_path / "npm"
    (npm_dir / "cdk").mkdir(parents=True)
    (npm_dir / "npm-tools.toml").write_text('[tools.cdk]\ncommands = ["cdk"]\n', encoding="utf-8")
    (npm_dir / "cdk" / "package.json").write_text("{}", encoding="utf-8")
    (npm_dir / "cdk" / "package-lock.json").write_text("{}", encoding="utf-8")
    log = tmp_path / "argv"
    fake = tmp_path / "fake"
    fake.write_text(f'#!/bin/sh\necho "$PWD $NPM_CONFIG_REGISTRY $@" >> {log}\n', encoding="utf-8")
    fake.chmod(0o755)
    p = Packages("http://cache:8080", "amd64", tmp_path / "scratch", sets_dir=sets, python=str(fake), npm_dir=npm_dir, npm=str(fake))
    assert p.set_commands == {"aws": "aws"} and p.npm_tools == {"cdk": "cdk"}
    assert p.need_commands(["aws", "cdk", "ls"]) is True and p.need_commands(["aws", "cdk"]) is False
    lines = log.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 2 and "--require-hashes" in lines[0]
    assert lines[1].startswith(f"{tmp_path / 'scratch' / 'npm' / 'cdk'} http://cache:8080/npm/ ci --ignore-scripts")
    assert p.installed == ["python set aws", "npm tool cdk"] and p.npm_bins == [str(tmp_path / "scratch" / "npm" / "cdk" / "node_modules" / ".bin")]


def test_the_cache_sends_a_mirror_file_from_disk_over_http(tmp_path: Path) -> None:
    import urllib.request

    from app.execution.lab_tools import Catalogue
    from app.tool_cache import ToolCache, make_handler

    tgz = b"x" * (3 << 20)  # bigger than one 1 MiB piece
    m, _ = _mirrors(tmp_path, {"https://registry.npmjs.org/big/-/big-1.0.0.tgz": tgz})
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(ToolCache(Catalogue((), ()), tmp_path / "tools"), m))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{server.server_address[1]}/npm/big/-/big-1.0.0.tgz"
        for want in ("download", "cache"):
            with urllib.request.urlopen(url) as r:
                assert r.read() == tgz and r.headers["X-Cache"] == want and r.headers["Content-Length"] == str(len(tgz))
    finally:
        server.shutdown()
