"""Emulators beside a sandbox lab command (app/data/lab_emulators.toml, D-231, KAN-96).

A sandbox run whose command needs an emulator (the command scan: `aws s3 ls` → moto, `gsutil` → fake-gcs, or the
writer's `emulators="postgres"` fence attribute) gets that emulator as a native sidecar of its own lab pod: it starts
clean, answers on 127.0.0.1 only inside the pod, and goes when the run ends. Only emulators the owner switched on
(SEO_LAB_EMULATORS) are ever started.

Standard library only: CI runs this file on the runner with the system python3.

    python3 seo-agent/app/execution/lab_emulators.py ci-check --arch amd64 --lab-image moks-cms-lab:ci
"""

from __future__ import annotations

import argparse
import re
import shlex
import subprocess
import sys
import tomllib
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path
from typing import Any

LIST_FILE = Path(__file__).resolve().parent.parent / "data" / "lab_emulators.toml"
_NAME_RE = re.compile(r"^[a-z][a-z0-9-]{0,20}$")
_IMAGE_RE = re.compile(r"^[a-z0-9.-]+(?::\d+)?/[a-z0-9._/-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$")
_ENV_RE = re.compile(r"^[A-Z_][A-Z0-9_]*$")
_CPU_RE = re.compile(r"^(?:\d+m|\d+(?:\.\d+)?)$")  # Kubernetes CPU quantities: 250m, 0.5, 1
_MEMORY_RE = re.compile(r"^\d+(?:Ki|Mi|Gi)$")
_TAG_RE = re.compile(r"lab:emulators=([a-z0-9,_-]+)")  # as lab_pool._TAG_RE: one tag for sidecars and the pool (D-279)
ALL = "all"  # SEO_LAB_EMULATORS=all: every emulator in the list (owner decision 2026-12-14, D-245)
# Words that start a command in a shell line (as lab_tools.commands_in, kept here so this file stays standalone).
_SPLIT_RE = re.compile(r"\|\||&&|[|;&\n(`]|\$\(")
_ASSIGN_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_PREFIX = frozenset({"sudo", "env", "time", "nohup", "exec", "command", "-p", "!"})
SIDECAR_PREFIX = "emu-"
LAB_UID = 10001


@dataclass(frozen=True)
class Emulator:
    name: str
    about: str
    image: str
    ports: tuple[int, ...]
    check: str
    args: tuple[str, ...] = ()
    command: tuple[str, ...] = ()
    env: dict[str, str] = field(default_factory=dict)
    writable: tuple[str, ...] = ()
    lab_env: dict[str, str] = field(default_factory=dict)
    commands: tuple[str, ...] = ()
    patterns: tuple[str, ...] = ()
    cpu: str = ""  # requests = limits for the sidecar (D-245); SEO_LAB_EMULATOR_CPU / _MEMORY override every emulator
    memory: str = ""
    example: str = ""  # D-279: one connect command the writer is shown; it selects this emulator (a test checks)

    def wanted_by(self, command: str, words: list[str]) -> bool:
        return any(c in words for c in self.commands) or any(re.search(p, command) for p in self.patterns)


def _strs(v: Any, where: str, key: str) -> tuple[str, ...]:
    if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
        raise ValueError(f"{where}: {key} must be a list of strings")
    return tuple(v)


def _env(v: Any, where: str, key: str) -> dict[str, str]:
    if not isinstance(v, dict) or not all(isinstance(k, str) and _ENV_RE.match(k) and isinstance(x, str) for k, x in v.items()):
        raise ValueError(f"{where}: {key} must map UPPER_CASE names to strings")
    return dict(v)


def load(path: Path = LIST_FILE) -> dict[str, Emulator]:
    """Read and check the list. Raises ValueError naming the entry and field that is wrong."""
    with open(path, "rb") as f:
        raw = tomllib.load(f)
    out: dict[str, Emulator] = {}
    ports_seen: dict[int, str] = {}
    for name, e in (raw.get("emulators") or {}).items():
        where = f"{path.name} [emulators.{name}]"
        if not _NAME_RE.match(name) or not isinstance(e, dict):
            raise ValueError(f"{where}: the name must be short lowercase letters, digits and dashes")
        if not isinstance(e.get("image"), str) or not _IMAGE_RE.match(e["image"]):
            raise ValueError(f"{where}: image must be registry/name:tag@sha256:<digest> (pinned by digest)")
        ports = e.get("ports")
        if not isinstance(ports, list) or not ports or not all(isinstance(p, int) and 1 <= p <= 65535 and not 15000 <= p <= 15099 for p in ports):
            raise ValueError(f"{where}: ports must be a non-empty list of ports outside Istio's 15000-15099")
        for p in ports:
            if p in ports_seen:
                raise ValueError(f"{where}: port {p} is also {ports_seen[p]}'s (emulators can share one pod)")
            ports_seen[p] = name
        if not isinstance(e.get("check"), str) or not e["check"].strip():
            raise ValueError(f"{where}: check is missing")
        writable = _strs(e.get("writable", []), where, "writable")
        if not all(w.startswith("/") for w in writable):
            raise ValueError(f"{where}: writable folders must be absolute paths")
        patterns = _strs(e.get("patterns", []), where, "patterns")
        for p in patterns:
            re.compile(p)
        cpu, memory = e.get("cpu", ""), e.get("memory", "")
        if not isinstance(cpu, str) or (cpu and not _CPU_RE.match(cpu)):
            raise ValueError(f"{where}: cpu must be a Kubernetes CPU quantity (250m, 0.5)")
        if not isinstance(memory, str) or (memory and not _MEMORY_RE.match(memory)):
            raise ValueError(f"{where}: memory must be a Kubernetes memory quantity (256Mi, 1Gi)")
        out[name] = Emulator(
            name=name, about=str(e.get("about") or name), image=e["image"], ports=tuple(ports), check=e["check"],
            args=_strs(e.get("args", []), where, "args"), command=_strs(e.get("command", []), where, "command"),
            env=_env(e.get("env", {}), where, "env"), writable=writable, lab_env=_env(e.get("lab_env", {}), where, "lab_env"),
            commands=_strs(e.get("commands", []), where, "commands"), patterns=patterns, cpu=cpu, memory=memory,
            example=str(e.get("example") or ""),
        )
    return out


@cache
def emulators() -> dict[str, Emulator]:
    return load()


def command_words(command: str) -> list[str]:
    words: list[str] = []
    for part in _SPLIT_RE.split(command or ""):
        for tok in part.split():
            if _ASSIGN_RE.match(tok) or tok in _PREFIX:
                continue
            if tok.startswith("#"):
                break
            words.append(tok.rsplit("/", 1)[-1])
            break
    return words


def parse_names(value: str) -> list[str]:
    """`"moto, postgres"` → ["moto", "postgres"] (lowercase, no duplicates, order kept). `all` stays as written:
    enabled_names() turns it into every emulator in the list."""
    return list(dict.fromkeys(n.strip().lower() for n in re.split(r"[,\s]+", value or "") if n.strip()))


def enabled_names(names: list[str] | tuple[str, ...], catalogue: dict[str, Emulator] | None = None) -> list[str]:
    """SEO_LAB_EMULATORS → the known emulators it switches on: `all` = every one in the list; unknown names dropped."""
    cat = emulators() if catalogue is None else catalogue
    if ALL in names:
        return list(cat)
    return [n for n in names if n in cat]


def select(command: str, tagged: list[str] | tuple[str, ...], enabled: list[str] | tuple[str, ...], catalogue: dict[str, Emulator] | None = None) -> tuple[list[Emulator], list[str]]:
    """The emulators this run gets, and the names it wanted that are off (or unknown). Wanted = the writer's tag plus
    what the command scan finds; only names in `enabled` (SEO_LAB_EMULATORS) are started."""
    cat = emulators() if catalogue is None else catalogue
    words = command_words(command)
    # D-279: `lab:emulators=name` in the command picks a sidecar too (pool names in it are the pool's, not wanted here).
    in_command = [n for m in _TAG_RE.finditer(command or "") for n in m.group(1).split(",") if n in cat]
    wanted = list(dict.fromkeys([*(n.lower() for n in tagged), *in_command, *(n for n, e in cat.items() if e.wanted_by(command, words))]))
    on = set(enabled)
    started = [cat[n] for n in wanted if n in cat and n in on]
    off = [n for n in wanted if n not in cat or n not in on]
    return started, off


def sidecar(e: Emulator, cpu: str = "", memory: str = "") -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """The native sidecar (an init container with restartPolicy Always, so it runs beside the lab container and stops
    with it) and its emptyDir volumes. Same restrictions as the lab container: non-root, read-only root, no
    capabilities; only `writable` folders can be written."""
    vols = [{"name": f"{SIDECAR_PREFIX}{e.name}-{i}", "emptyDir": {}} for i in range(len(e.writable))]
    c: dict[str, Any] = {
        "name": f"{SIDECAR_PREFIX}{e.name}",
        "image": e.image,
        "imagePullPolicy": "IfNotPresent",  # pinned by digest: the same bytes every time
        "restartPolicy": "Always",
        "env": [{"name": k, "value": v} for k, v in e.env.items()],
        "securityContext": {"allowPrivilegeEscalation": False, "readOnlyRootFilesystem": True, "capabilities": {"drop": ["ALL"]}, "runAsNonRoot": True, "runAsUser": LAB_UID, "runAsGroup": LAB_UID},
        "volumeMounts": [{"name": v["name"], "mountPath": w} for v, w in zip(vols, e.writable, strict=True)],
    }
    if e.command:
        c["command"] = list(e.command)
    if e.args:
        c["args"] = list(e.args)
    # The setting (cpu, memory) wins when set; otherwise the emulator's own size from the list (D-245).
    res = {k: v for k, v in (("cpu", cpu or e.cpu), ("memory", memory or e.memory)) if v}
    if res:
        c["resources"] = {"requests": dict(res), "limits": dict(res)}
    return c, vols


def lab_env(chosen: list[Emulator]) -> dict[str, str]:
    """The lab container's env for these emulators, plus LAB_EMULATORS ("name:port,…") for the runner's wait."""
    env: dict[str, str] = {}
    for e in chosen:
        env.update(e.lab_env)
    if chosen:
        env["LAB_EMULATORS"] = ",".join(f"{e.name}:{e.ports[0]}" for e in chosen)
    return env


def describe(enabled: list[str] | tuple[str, ...]) -> str:
    """For the writer: the emulators switched on, "" when none."""
    cat = emulators()
    return "; ".join(f"{n} ({cat[n].about})" for n in enabled if n in cat)


ENV_VALUE_SHOWN = 48  # longer values (a connection string) are named only: the command reads them from the env


def env_text(env: dict[str, str]) -> str:
    """`KEY=value, …` for the writer, a long value as its name alone (D-279)."""
    return ", ".join(f"{k}={v}" if len(v) <= ENV_VALUE_SHOWN else k for k, v in env.items())


def connect_lines(enabled: list[str] | tuple[str, ...]) -> list[str]:
    """For the writer, one line per switched-on emulator: its env and its connect example, from the list (D-279)."""
    cat = emulators()
    out = []
    for n in enabled:
        if n not in cat:
            continue
        e = cat[n]
        out.append(f"{n} ({e.about}): env {env_text(e.lab_env)}" + (f"; e.g. `{e.example}`" if e.example else ""))
    return out


# --- CI: start each emulator the way the pod does and check it from the lab image --------------------------------


def _docker(*args: str, check: bool = True, timeout: int = 600) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["docker", *args], capture_output=True, text=True, timeout=timeout, check=check)  # noqa: S603, S607


def ci_check(arch: str, lab_image: str, names: list[str] | None = None, wait_s: int = 90) -> list[str]:
    problems: list[str] = []
    for e in emulators().values():
        if names and e.name not in names:
            continue
        cname = f"ci-emu-{e.name}"
        _docker("rm", "-f", cname, check=False)
        run = ["run", "-d", "--name", cname, "--platform", f"linux/{arch}", "--read-only", "--user", f"{LAB_UID}:{LAB_UID}", "--cap-drop", "ALL", "--security-opt", "no-new-privileges"]
        for w in e.writable:
            run += ["--tmpfs", f"{w}:rw,uid={LAB_UID},gid={LAB_UID},mode=0755"]
        for k, v in e.env.items():
            run += ["-e", f"{k}={v}"]
        if e.command:
            run += ["--entrypoint", e.command[0]]
        run += [e.image, *e.command[1:], *e.args]
        p = _docker(*run, check=False)
        if p.returncode != 0:
            problems.append(f"{e.name}: did not start: {p.stderr.strip()[-300:]}")
            continue
        script = f"for i in $(seq {wait_s}); do ( {e.check} ) >/dev/null 2>&1 && exit 0; sleep 1; done; ( {e.check} ); exit 1"
        envs = [x for k, v in e.lab_env.items() for x in ("-e", f"{k}={v}")]
        c = _docker("run", "--rm", "--network", f"container:{cname}", *envs, lab_image, "/bin/bash", "-c", script, check=False)
        if c.returncode == 0:
            print(f"ok {e.name} ({arch})")
        else:
            logs = _docker("logs", "--tail", "30", cname, check=False)
            problems.append(f"{e.name} ({arch}): check failed: {shlex.quote(e.check)[:120]}\n{(c.stdout + c.stderr).strip()[-300:]}\n--- emulator log ---\n{(logs.stdout + logs.stderr).strip()[-1500:]}")
        _docker("rm", "-f", cname, check=False)
    return problems


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    ci = sub.add_parser("ci-check", help="start every emulator as the pod does and check it from the lab image")
    ci.add_argument("--arch", required=True, choices=("amd64", "arm64"))
    ci.add_argument("--lab-image", required=True)
    ci.add_argument("--only", default="", help="comma-separated emulator names")
    sub.add_parser("list", help="check the list and print it")
    args = ap.parse_args(argv)
    if args.cmd == "list":
        for e in load().values():
            print(f"{e.name}: {e.image} ports {','.join(map(str, e.ports))}")
        return 0
    problems = ci_check(args.arch, args.lab_image, parse_names(args.only) or None)
    for p in problems:
        print(p, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
