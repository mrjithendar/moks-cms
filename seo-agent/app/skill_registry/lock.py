"""The skills lock file, `app/data/skills.lock.json`: each skill's version and the sha256 of its files at that version.

It is what makes `metadata.version` mean something. A skill whose files no longer match the hash recorded for its
version changed without a version bump, and is refused (`changed_without_version_bump`), in CI and at run time alike:
an agent is only ever told text that a reviewed commit recorded under that exact version.

Updating it: bump `metadata.version` in the skill's SKILL.md, then

    uv run python -m app.skill_registry lock

which refuses a changed skill whose version was not raised (or went down). tests/test_skill_registry.py fails until
the lock matches the files.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .package import DATA_DIR, Issue, SkillPackage, version_key

LOCK_PATH = DATA_DIR / "skills.lock.json"
LOCK_FORMAT = 1


class LockError(Exception):
    """The lock cannot be written as asked (a changed skill without a higher version)."""


def read(path: Path = LOCK_PATH) -> tuple[dict[str, dict[str, str]], list[Issue]]:
    """{name: {version, sha256}} and any problem reading it (a missing or broken lock locks nothing)."""
    if not path.is_file():
        return {}, [Issue("no_lock", f"{path.name} does not exist: run `python -m app.skill_registry lock`")]
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        return {}, [Issue("invalid_lock", f"{path.name} is not valid JSON: {e}")]
    skills = raw.get("skills") if isinstance(raw, dict) else None
    if not isinstance(skills, dict) or raw.get("format") != LOCK_FORMAT:
        return {}, [Issue("invalid_lock", f"{path.name} must be {{\"format\": {LOCK_FORMAT}, \"skills\": {{…}}}}")]
    out: dict[str, dict[str, str]] = {}
    for name, entry in skills.items():
        if isinstance(entry, dict) and isinstance(entry.get("version"), str) and isinstance(entry.get("sha256"), str):
            out[str(name)] = {"version": entry["version"], "sha256": entry["sha256"]}
    return out, []


def check(packages: dict[str, SkillPackage], found: list[str], lock: dict[str, dict[str, str]]) -> list[Issue]:
    """Each valid package against its lock entry. An error here makes that skill unusable."""
    issues: list[Issue] = []
    for name, pkg in packages.items():
        entry = lock.get(name)
        if entry is None:
            issues.append(Issue("not_locked", f"{name} {pkg.version} is not in the lock file: run `python -m app.skill_registry lock`", name))
        elif entry["version"] != pkg.version:
            issues.append(Issue("lock_outdated", f"SKILL.md says {pkg.version}, the lock file {entry['version']}: run `python -m app.skill_registry lock`", name))
        elif entry["sha256"] != pkg.sha256:
            issues.append(Issue("changed_without_version_bump", f"{name}'s files changed but its version is still {pkg.version}: raise metadata.version, then run the lock command", name))
    for name in sorted(set(lock) - set(found)):
        issues.append(Issue("locked_but_missing", f"the lock file lists {name}, which is not in the skills directory: run the lock command", name, severity="warning"))
    return issues


def write(packages: dict[str, SkillPackage], path: Path = LOCK_PATH) -> dict[str, dict[str, str]]:
    """Record the current version and hash of every valid package. Refuses a package whose files changed while its
    version stayed the same or went down."""
    current, _ = read(path)
    problems: list[str] = []
    for name, pkg in sorted(packages.items()):
        old = current.get(name)
        if old is None or old["sha256"] == pkg.sha256:
            continue
        try:
            older = version_key(old["version"])
        except ValueError:
            continue  # a broken entry is simply replaced
        if version_key(pkg.version) <= older:
            problems.append(f"{name}: files changed but version {pkg.version} is not higher than the locked {old['version']}")
    if problems:
        raise LockError("; ".join(problems))
    out: dict[str, Any] = {
        "format": LOCK_FORMAT,
        "skills": {name: {"version": pkg.version, "sha256": pkg.sha256} for name, pkg in sorted(packages.items())},
    }
    path.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    return out["skills"]
