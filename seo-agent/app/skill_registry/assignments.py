"""Which agents get which skills: `app/data/skill_assignments.yaml`, data rather than agent code.

    profiles:
      editorial_researcher:                       # a profile: one kind of agent, by its job
        title: Editorial Researcher
        bind: [editorial_intelligence.researcher] # the crew agents that are this profile: "<crew>.<agent>" or "<crew>.*"
        skills: [content-research, fact-checking] # in order; "name@1" or "name@1.2" pins a major or minor version

An agent is matched by its crew key and agent key exactly as the existing skills match them (app/crews/skills.py), so
giving an agent skills, or taking them away, is a change to this file alone. A pin that the installed version does not
satisfy keeps that skill from the profile's agents (`version_mismatch`), as a missing skill does (`missing_skill`).
Every skill a profile's skill requires must be in the same profile: dependencies never reach an agent that was not
given them (`dependency_not_assigned`).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

from .package import DATA_DIR, NAME_RE, Issue, SkillPackage

ASSIGNMENTS_PATH = DATA_DIR / "skill_assignments.yaml"
PROFILE_RE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
BIND_RE = re.compile(r"^[a-z0-9_]{1,64}\.(?:[a-z0-9_]{1,64}|\*)$")
PIN_RE = re.compile(r"^(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:\.(0|[1-9]\d*))?$")
MAX_PROFILES = 100


@dataclass(frozen=True)
class SkillPin:
    name: str
    pin: str | None = None  # "1", "1.2" or "1.2.3"

    def satisfied_by(self, version: str) -> bool:
        if self.pin is None:
            return True
        want = self.pin.split(".")
        return version.split(".")[: len(want)] == want

    def __str__(self) -> str:
        return f"{self.name}@{self.pin}" if self.pin else self.name


@dataclass(frozen=True)
class Profile:
    key: str
    title: str
    bind: tuple[str, ...]
    skills: tuple[SkillPin, ...]

    def binds(self, crew: str, agent: str) -> bool:
        return f"{crew}.{agent}" in self.bind or f"{crew}.*" in self.bind

    def summary(self) -> dict[str, Any]:
        return {"key": self.key, "title": self.title, "bind": list(self.bind), "skills": [str(s) for s in self.skills]}


def parse_pin(raw: Any) -> SkillPin | None:
    text = str(raw or "").strip()
    name, _, pin = text.partition("@")
    if not NAME_RE.match(name) or len(name) > 64 or (pin and not PIN_RE.match(pin)):
        return None
    return SkillPin(name, pin or None)


def load(path: Path = ASSIGNMENTS_PATH) -> tuple[list[Profile], list[Issue]]:
    """The profiles as written (structure checked; skills not looked up yet: see `check`)."""
    if not path.is_file():
        return [], [Issue("no_assignments", f"{path.name} does not exist")]
    try:
        raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as e:
        return [], [Issue("invalid_assignments", f"{path.name} is not valid YAML: {' '.join(str(e).split())[:300]}")]
    profiles_raw = raw.get("profiles") if isinstance(raw, dict) else None
    if not isinstance(profiles_raw, dict):
        return [], [Issue("invalid_assignments", f"{path.name} must have a `profiles:` mapping")]
    if len(profiles_raw) > MAX_PROFILES:
        return [], [Issue("invalid_assignments", f"{len(profiles_raw)} profiles; at most {MAX_PROFILES}")]

    issues: list[Issue] = []
    out: list[Profile] = []
    bound: dict[str, str] = {}
    for key, body in profiles_raw.items():
        key = str(key)
        if not PROFILE_RE.match(key):
            issues.append(Issue("invalid_profile", f"profile key {key!r} must be lowercase letters, digits and '_'", profile=key))
            continue
        if not isinstance(body, dict):
            issues.append(Issue("invalid_profile", "a profile must be a mapping with title, bind and skills", profile=key))
            continue
        title = " ".join(str(body.get("title") or "").split())
        if not title:
            issues.append(Issue("invalid_profile", "a profile needs a title", profile=key))
        bind_raw = body.get("bind")
        binds: list[str] = []
        for b in bind_raw if isinstance(bind_raw, list) else []:
            b = str(b)
            if not BIND_RE.match(b):
                issues.append(Issue("invalid_bind", f"bind {b!r} must be '<crew>.<agent>' or '<crew>.*'", profile=key))
            elif b in bound:
                issues.append(Issue("duplicate_bind", f"{b} is already bound to profile {bound[b]}", profile=key))
            else:
                bound[b] = key
                binds.append(b)
        if not isinstance(bind_raw, list) or not bind_raw:
            issues.append(Issue("invalid_profile", "a profile needs a non-empty bind list", profile=key))
        pins: list[SkillPin] = []
        skills_raw = body.get("skills")
        for s in skills_raw if isinstance(skills_raw, list) else []:
            pin = parse_pin(s)
            if pin is None:
                issues.append(Issue("invalid_skill_ref", f"{s!r} is not a skill name, optionally with @<major>[.<minor>[.<patch>]]", profile=key))
            elif any(p.name == pin.name for p in pins):
                issues.append(Issue("duplicate_skill", f"{pin.name} is listed twice", pin.name, key))
            else:
                pins.append(pin)
        if not isinstance(skills_raw, list) or not skills_raw:
            issues.append(Issue("invalid_profile", "a profile needs a non-empty skills list", profile=key))
        out.append(Profile(key, title or key, tuple(binds), tuple(pins)))
    return out, issues


def check(profiles: list[Profile], packages: dict[str, SkillPackage], found: list[str], *, max_skills: int, max_chars: int) -> list[Issue]:
    """Each profile's skills against the catalogue: missing, invalid, pinned to another version, a dependency the
    profile lacks, and the per-agent limits of app/crews/skills.py (more would be left out at run time)."""
    issues: list[Issue] = []
    for p in profiles:
        names = {s.name for s in p.skills}
        usable: list[SkillPackage] = []
        for s in p.skills:
            pkg = packages.get(s.name)
            if pkg is None:
                if s.name in found:
                    issues.append(Issue("invalid_skill", f"{s.name} is installed but not valid, so its agents run without it", s.name, p.key))
                else:
                    issues.append(Issue("missing_skill", f"{s.name} is not installed", s.name, p.key))
                continue
            if not s.satisfied_by(pkg.version):
                issues.append(Issue("version_mismatch", f"pinned to {s.pin}, installed {pkg.version}", s.name, p.key))
                continue
            for dep in pkg.requires:
                if dep not in names:
                    issues.append(Issue("dependency_not_assigned", f"{s.name} requires {dep}, which this profile does not have", s.name, p.key))
            usable.append(pkg)
        if len(usable) > max_skills:
            issues.append(Issue("too_many_skills", f"{len(usable)} skills; an agent gets at most {max_skills}", profile=p.key))
        chars = sum(len(u.instructions) for u in usable)
        if chars > max_chars:
            issues.append(Issue("profile_too_long", f"{chars} characters of skills; an agent gets at most {max_chars}", profile=p.key))
    return issues
